import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalcDecimal } from '../../core/calculator';
import { CargoDatabase } from '../../db/cargoDb';
import {
  upsertCategory,
  upsertProduct,
  upsertSupplier,
} from '../../db/catalogRepo';
import {
  duplicateShipment,
  getShipmentDetails,
  listShipmentRevisions,
  listShipments,
  parseShipmentRevisionSnapshot,
  softDeleteShipment,
  upsertShipment,
} from '../../db/shipmentsRepo';
import { calculateShipmentWithLrm } from '../shipmentCalculationAdapter';

let dbName: string;
let db: CargoDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dbName = `cargo_stage6_2_test_${Date.now()}_${seq}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

describe('Подэтап 6.2: shipmentsRepo и shipmentCalculationAdapter', () => {
  it('воспроизводит контрольный пример PRD (2 490 USD / 30 378 000 UZS), 4 цены за единицу и доп. расходы в CNY/USD/UZS', async () => {
    const userId = 'user-prd';

    const saved = await upsertShipment(
      userId,
      {
        id: '00000000-0000-0000-0000-000000000100',
        status: 'saved',
        title: 'Контрольная поставка PRD',
        shipmentDate: '2026-12-15',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-15T09:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-15T09:05:00.000Z',
        usdUzsSourceDate: '15.12.2026',
        items: [
          {
            id: '00000000-0000-0000-0000-000000000001',
            productName: 'Кроссовки',
            categoryName: 'Обувь',
            supplierName: 'Поставщик А',
            boxesCount: 10,
            unitsPerBox: 20,
            boxCbm: '0.08',
            unitPriceCny: '58.00',
            boxLengthCm: 50,
            boxWidthCm: 40,
            boxHeightCm: 40,
          },
          {
            id: '00000000-0000-0000-0000-000000000002',
            productName: 'Рюкзак',
            categoryName: 'Аксессуары',
            supplierName: 'Поставщик Б',
            boxesCount: 5,
            unitsPerBox: 24,
            boxCbm: '0.24',
            unitPriceCny: '36.25',
          },
        ],
        expenses: [
          { id: 'exp-1', title: 'Упаковка', amount: '145', currency: 'CNY' },
          { id: 'exp-2', title: 'Страховка', amount: '15', currency: 'USD' },
          { id: 'exp-3', title: 'Разгрузка', amount: '183000', currency: 'UZS' },
        ],
      },
      db
    );

    expect(saved.shipment.total_cbm).toBe('2');
    expect(saved.shipment.total_cost_usd).toBe('2490');
    expect(saved.shipment.total_cost_uzs).toBe('30378000');

    expect(saved.calculation).not.toBeNull();
    const calc = saved.calculation!;

    // Проверка направлений курсов и доп. расходов (20 + 15 + 15 = 50 USD)
    expect(calc.exact.cnyUsdRate.toString()).toBe('7.25');
    expect(calc.exact.usdUzsRate.toString()).toBe('12200');
    expect(calc.exact.totalExtraExpensesUsd.toString()).toBe('50');

    // Распределение доп. расходов по доле CBM (40% = 20 USD и 60% = 30 USD)
    const itemA = calc.items[0];
    const itemB = calc.items[1];
    expect(itemA.exact.cbmShare.toString()).toBe('0.4');
    expect(itemA.exact.extraExpensesUsd.toString()).toBe('20');
    expect(itemB.exact.cbmShare.toString()).toBe('0.6');
    expect(itemB.exact.extraExpensesUsd.toString()).toBe('30');

    // 4 цены за единицу для Кроссовок: 58.00 CNY | 8.00 USD | 8.58 USD | 104 676 UZS
    expect(itemA.displayUnitPrices.purchaseCny?.toFixed(2)).toBe('58.00');
    expect(itemA.displayUnitPrices.purchaseUsd?.toFixed(2)).toBe('8.00');
    expect(itemA.displayUnitPrices.landedUsd?.toFixed(2)).toBe('8.58');
    expect(itemA.displayUnitPrices.landedUzs?.toFixed(0)).toBe('104676');

    // 4 цены за единицу для Рюкзака: 36.25 CNY | 5.00 USD | 6.45 USD | 78 690 UZS
    expect(itemB.displayUnitPrices.purchaseCny?.toFixed(2)).toBe('36.25');
    expect(itemB.displayUnitPrices.purchaseUsd?.toFixed(2)).toBe('5.00');
    expect(itemB.displayUnitPrices.landedUsd?.toFixed(2)).toBe('6.45');
    expect(itemB.displayUnitPrices.landedUzs?.toFixed(0)).toBe('78690');

    // Проверка сохранения 4 цен и packaging snapshot в shipment_revisions
    expect(saved.revisions).toHaveLength(1);
    const snap = parseShipmentRevisionSnapshot(saved.revisions[0]);
    expect(snap.items[0].boxLengthCm).toBe(50);
    expect(snap.items[0].unitPricesDisplay).toEqual({
      purchaseCny: '58.00',
      purchaseUsd: '8.00',
      landedUsd: '8.58',
      landedUzs: '104676',
    });
    expect(snap.totalsDisplay?.totalCostUsd).toBe('2490.00');
    expect(snap.totalsDisplay?.totalCostUzs).toBe('30378000');
  });

  it('гарантирует точное совпадение суммы LRM-строк с округлёнными итогами поставки при дробных долях', () => {
    const calc = calculateShipmentWithLrm({
      cargoRatePerCbm: '115.33',
      cnyUsdRate: '7.2345',
      usdUzsRate: '12847',
      expenses: [
        { id: 'e1', title: 'Сбор CNY', amount: '100', currency: 'CNY' },
        { id: 'e2', title: 'Страховка USD', amount: '33.33', currency: 'USD' },
        { id: 'e3', title: 'Разгрузка UZS', amount: '250000', currency: 'UZS' },
      ],
      items: [
        {
          id: 'c0000000-0000-0000-0000-000000000003',
          productName: 'Товар C',
          boxesCount: 3,
          unitsPerBox: 17,
          boxCbm: '0.071234',
          unitPriceCny: '41.55',
        },
        {
          id: 'a0000000-0000-0000-0000-000000000001',
          productName: 'Товар A',
          boxesCount: 3,
          unitsPerBox: 17,
          boxCbm: '0.071234',
          unitPriceCny: '41.55',
        },
        {
          id: 'b0000000-0000-0000-0000-000000000002',
          productName: 'Товар B',
          boxesCount: 2,
          unitsPerBox: 11,
          boxCbm: '0.094321',
          unitPriceCny: '63.10',
        },
      ],
    });

    const sumPurchaseCny = calc.items.reduce(
      (s, i) => s.plus(i.allocated.purchaseCny),
      new CalcDecimal(0)
    );
    const sumPurchaseUsd = calc.items.reduce(
      (s, i) => s.plus(i.allocated.purchaseUsd),
      new CalcDecimal(0)
    );
    const sumBaseDelivery = calc.items.reduce(
      (s, i) => s.plus(i.allocated.baseDeliveryUsd),
      new CalcDecimal(0)
    );
    const sumExtraExpenses = calc.items.reduce(
      (s, i) => s.plus(i.allocated.extraExpensesUsd),
      new CalcDecimal(0)
    );
    const sumTotalUsd = calc.items.reduce(
      (s, i) => s.plus(i.allocated.totalCostUsd),
      new CalcDecimal(0)
    );
    const sumTotalUzs = calc.items.reduce(
      (s, i) => s.plus(i.allocated.totalCostUzs),
      new CalcDecimal(0)
    );

    expect(sumPurchaseCny.toFixed(2)).toBe(calc.totalsDisplay.totalPurchaseCny.toFixed(2));
    expect(sumPurchaseUsd.toFixed(2)).toBe(calc.totalsDisplay.totalPurchaseUsd.toFixed(2));
    expect(sumBaseDelivery.toFixed(2)).toBe(calc.totalsDisplay.totalBaseDeliveryUsd.toFixed(2));
    expect(sumExtraExpenses.toFixed(2)).toBe(calc.totalsDisplay.totalExtraExpensesUsd.toFixed(2));
    expect(sumTotalUsd.toFixed(2)).toBe(calc.totalsDisplay.totalCostUsd.toFixed(2));
    expect(sumTotalUzs.toFixed(0)).toBe(calc.totalsDisplay.totalCostUzs.toFixed(0));
  });

  it('поддерживает несколько товаров и поставщиков и сохраняет исторические snapshots неизменными после правок каталога и курсов', async () => {
    const userId = 'user-snapshot';
    const cat = await upsertCategory(userId, { name: 'Электроника' }, db);
    const sup1 = await upsertSupplier(userId, { name: 'Шэньчжэнь Фабрика' }, db);
    const sup2 = await upsertSupplier(userId, { name: 'Иу Опт' }, db);

    const prod1 = await upsertProduct(
      userId,
      {
        name: 'Наушники',
        categoryId: cat.id,
        defaultSupplierId: sup1.id,
        defaultUnitsPerBox: 50,
        defaultBoxCbm: '0.050000',
        defaultPriceCny: '30',
      },
      db
    );
    const prod2 = await upsertProduct(
      userId,
      {
        name: 'Зарядное устройство',
        categoryId: cat.id,
        defaultSupplierId: sup2.id,
        defaultUnitsPerBox: 100,
        defaultBoxCbm: '0.040000',
        defaultPriceCny: '15',
      },
      db
    );

    const saved = await upsertShipment(
      userId,
      {
        status: 'saved',
        title: 'Сборный груз #1',
        cargoRatePerCbm: '100',
        cnyUsdRate: '7.5',
        usdUzsRate: '12000',
        usdUzsSource: 'cbu',
        items: [
          {
            productId: prod1.id,
            boxesCount: 4,
            unitsPerBox: 50,
            boxCbm: '0.05',
            unitPriceCny: '30',
          },
          {
            productId: prod2.id,
            boxesCount: 5,
            unitsPerBox: 100,
            boxCbm: '0.04',
            unitPriceCny: '15',
          },
        ],
        expenses: [{ title: 'Досмотр', amount: '40', currency: 'USD' }],
      },
      db
    );

    const originalTotalUsd = saved.shipment.total_cost_usd;
    const originalTotalUzs = saved.shipment.total_cost_uzs;

    // Изменяем справочники (категорию, поставщиков, товары) и глобальный курс в settings
    await upsertCategory(userId, { id: cat.id, name: 'Переименованная категория' }, db);
    await upsertSupplier(userId, { id: sup1.id, name: 'Новый Поставщик 1' }, db);
    await upsertSupplier(userId, { id: sup2.id, name: 'Новый Поставщик 2' }, db);
    await upsertProduct(
      userId,
      {
        id: prod1.id,
        name: 'Наушники V2 (дороже)',
        categoryId: cat.id,
        defaultSupplierId: sup1.id,
        defaultUnitsPerBox: 10,
        defaultBoxCbm: '0.99',
        defaultPriceCny: '999',
      },
      db
    );
    await db.workspace_settings.put({
      key: 'exchange_rates',
      value: {
        cnyPerUsd: 6.5,
        cnyUsdUpdatedAt: '2026-12-16T10:00:00.000Z',
        uzsPerUsd: 13500,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-16T10:00:00.000Z',
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        lastManualUsdUzs: 13500,
        updatedAt: '2026-12-16T10:00:00.000Z',
      },
      updated_at: '2026-12-16T10:00:00.000Z',
    });

    // Перечитываем сохранённую поставку — все снимки и расчётные суммы неизменны
    const reloaded = await getShipmentDetails(userId, saved.shipment.id, { db });
    expect(reloaded).not.toBeNull();
    expect(reloaded!.shipment.cny_usd_rate).toBe('7.5');
    expect(reloaded!.shipment.usd_uzs_rate).toBe('12000');
    expect(reloaded!.shipment.total_cost_usd).toBe(originalTotalUsd);
    expect(reloaded!.shipment.total_cost_uzs).toBe(originalTotalUzs);
    const reloadedItem1 = reloaded!.items.find((i) => i.product_id === prod1.id);
    const reloadedItem2 = reloaded!.items.find((i) => i.product_id === prod2.id);
    expect(reloadedItem1?.product_name).toBe('Наушники');
    expect(reloadedItem1?.supplier_name).toBe('Шэньчжэнь Фабрика');
    expect(reloadedItem1?.category_name).toBe('Электроника');
    expect(reloadedItem2?.product_name).toBe('Зарядное устройство');
    expect(reloadedItem2?.supplier_name).toBe('Иу Опт');
    expect(reloadedItem2?.category_name).toBe('Электроника');
  });

  it('создаёт новую ревизию в shipment_revisions при редактировании без изменения предыдущих версий', async () => {
    const userId = 'user-rev';
    const v1 = await upsertShipment(
      userId,
      {
        status: 'saved',
        title: 'Партия Ревизия 1',
        cargoRatePerCbm: '100',
        cnyUsdRate: '7.2',
        usdUzsRate: '12500',
        usdUzsSource: 'manual',
        items: [
          {
            id: 'item-rev-1',
            productName: 'Товар 1',
            boxesCount: 2,
            unitsPerBox: 10,
            boxCbm: '0.1',
            unitPriceCny: '72',
          },
        ],
        expenses: [],
      },
      db
    );

    expect(v1.shipment.version).toBe(1);
    expect(v1.revisions).toHaveLength(1);
    expect(v1.revisions[0].revision_number).toBe(1);

    // Редактируем поставку (меняем цену, добавляем расход и удаляем/добавляем товар)
    const v2 = await upsertShipment(
      userId,
      {
        id: v1.shipment.id,
        status: 'saved',
        title: 'Партия Ревизия 2',
        cargoRatePerCbm: '110',
        cnyUsdRate: '7.2',
        usdUzsRate: '12500',
        usdUzsSource: 'manual',
        items: [
          {
            id: 'item-rev-1',
            productName: 'Товар 1 обновлённый',
            boxesCount: 3,
            unitsPerBox: 10,
            boxCbm: '0.1',
            unitPriceCny: '72',
          },
        ],
        expenses: [{ title: 'Упаковка', amount: '25', currency: 'USD' }],
      },
      db
    );

    expect(v2.shipment.version).toBe(2);
    const revisions = await listShipmentRevisions(userId, v1.shipment.id, { db });
    expect(revisions).toHaveLength(2);
    expect(revisions.map((r) => r.revision_number)).toEqual([2, 1]);

    // Снимок ревизии 1 остался абсолютно нетронутым
    const snap1 = parseShipmentRevisionSnapshot(revisions[1]);
    const snap2 = parseShipmentRevisionSnapshot(revisions[0]);
    expect(snap1.shipment.title).toBe('Партия Ревизия 1');
    expect(snap1.items[0].productName).toBe('Товар 1');
    expect(snap1.items[0].boxesCount).toBe(2);
    expect(snap1.expenses).toHaveLength(0);

    expect(snap2.shipment.title).toBe('Партия Ревизия 2');
    expect(snap2.items[0].productName).toBe('Товар 1 обновлённый');
    expect(snap2.items[0].boxesCount).toBe(3);
    expect(snap2.expenses).toHaveLength(1);
  });

  it('строго изолирует поставки, ревизии, дублирование и мягкое удаление по user_id', async () => {
    const userA = 'user-alpha';
    const userB = 'user-beta';

    const shipA = await upsertShipment(
      userA,
      {
        status: 'saved',
        title: 'Поставка Альфа',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        usdUzsRate: '12200',
        usdUzsSource: 'cbu',
        items: [
          {
            productName: 'Товар Альфы',
            boxesCount: 5,
            unitsPerBox: 10,
            boxCbm: '0.1',
            unitPriceCny: '50',
          },
        ],
        expenses: [],
      },
      db
    );

    expect(await listShipments(userA, { db })).toHaveLength(1);
    expect(await listShipments(userB, { db })).toHaveLength(0);
    expect(await getShipmentDetails(userB, shipA.shipment.id, { db })).toBeNull();
    expect(await listShipmentRevisions(userB, shipA.shipment.id, { db })).toHaveLength(0);
    expect(await duplicateShipment(userB, shipA.shipment.id, { db })).toBeNull();
    expect(await softDeleteShipment(userB, shipA.shipment.id, db)).toBe(false);

    await expect(
      upsertShipment(
        userB,
        {
          id: shipA.shipment.id,
          status: 'draft',
          title: 'Чужое изменение',
          cargoRatePerCbm: '0',
          cnyUsdRate: null,
          usdUzsRate: null,
          usdUzsSource: 'manual',
          items: [],
          expenses: [],
        },
        db
      )
    ).rejects.toThrow();

    // Дублирование и мягкое удаление работают для владельца
    const duplicated = await duplicateShipment(userA, shipA.shipment.id, { db });
    expect(duplicated?.shipment.status).toBe('draft');
    expect(duplicated?.shipment.id).not.toBe(shipA.shipment.id);
    expect(await listShipments(userA, { db })).toHaveLength(2);

    expect(await softDeleteShipment(userA, shipA.shipment.id, db)).toBe(true);
    expect(await listShipments(userA, { db })).toHaveLength(1);
  });

  it('полностью откатывает транзакцию Dexie при ошибке сохранения без частичных записей', async () => {
    const userId = 'user-rollback';

    // 1. Сначала создаём валидную поставку
    const initial = await upsertShipment(
      userId,
      {
        status: 'saved',
        title: 'Исходная поставка',
        cargoRatePerCbm: '100',
        cnyUsdRate: '7.2',
        usdUzsRate: '12200',
        usdUzsSource: 'manual',
        items: [
          {
            id: 'item-rb-1',
            productName: 'Товар исходный',
            boxesCount: 2,
            unitsPerBox: 10,
            boxCbm: '0.1',
            unitPriceCny: '40',
          },
        ],
        expenses: [{ id: 'exp-rb-1', title: 'Упаковка', amount: '10', currency: 'USD' }],
      },
      db
    );

    // 2. Имитируем системный сбой на самом последнем шаге транзакции (добавление ревизии)
    const revSpy = vi
      .spyOn(db.shipment_revisions, 'add')
      .mockRejectedValueOnce(new Error('DiskQuotaExceededDuringRevision'));

    await expect(
      upsertShipment(
        userId,
        {
          id: initial.shipment.id,
          status: 'saved',
          title: 'Повреждённое обновление',
          cargoRatePerCbm: '999',
          cnyUsdRate: '7.2',
          usdUzsRate: '12200',
          usdUzsSource: 'manual',
          items: [
            {
              id: 'item-rb-2',
              productName: 'Новый товар (не должен сохраниться)',
              boxesCount: 9,
              unitsPerBox: 10,
              boxCbm: '0.2',
              unitPriceCny: '80',
            },
          ],
          expenses: [{ id: 'exp-rb-2', title: 'Несуществующий расход', amount: '500', currency: 'USD' }],
        },
        db
      )
    ).rejects.toThrow('DiskQuotaExceededDuringRevision');

    revSpy.mockRestore();

    // Все таблицы (shipments, shipment_items, shipment_expenses, shipment_revisions) остались в исходном состоянии
    const afterFailure = await getShipmentDetails(userId, initial.shipment.id, { db });
    expect(afterFailure?.shipment.title).toBe('Исходная поставка');
    expect(afterFailure?.shipment.version).toBe(1);
    expect(afterFailure?.items).toHaveLength(1);
    expect(afterFailure?.items[0].id).toBe('item-rb-1');
    expect(afterFailure?.items[0].product_name).toBe('Товар исходный');
    expect(afterFailure?.expenses).toHaveLength(1);
    expect(afterFailure?.expenses[0].id).toBe('exp-rb-1');
    expect(afterFailure?.revisions).toHaveLength(1);
  });
});
