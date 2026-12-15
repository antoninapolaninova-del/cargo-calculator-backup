import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CargoDatabase } from '../../db/cargoDb';
import {
  upsertCategory,
  upsertProduct,
  upsertSupplier,
} from '../../db/catalogRepo';
import {
  getShipmentDetails,
  listShipmentRevisions,
  listShipments,
  parseShipmentRevisionSnapshot,
  upsertShipment,
} from '../../db/shipmentsRepo';
import {
  buildEditorDraftFromShipment,
  buildInitialEditorDraft,
  buildShipmentSummaries,
  buildUpsertInputFromDraft,
  clearShipmentEditorDraft,
  computeDraftCalculation,
  convertItemPriceToCnyExact,
  createDraftItemFromProduct,
  filterShipmentSummaries,
  loadShipmentEditorDraft,
  saveShipmentEditorDraft,
} from '../../utils/shipmentHelpers';

let dbName: string;
let db: CargoDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dbName = `cargo_stage6_4_test_${Date.now()}_${seq}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

describe('Подэтап 6.4: Поток редактора поставок, порядок, черновики и контрольный пример PRD', () => {
  it('проверяет контрольный пример PRD через черновик редактора (4 цены, доп. расходы в CNY/USD/UZS)', async () => {
    const userId = 'user-64-prd';
    const draft = buildInitialEditorDraft(userId, {
      cnyPerUsd: 7.25,
      cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
      uzsPerUsd: 12200,
      usdUzsSource: 'cbu',
      usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
      usdUzsSourceDate: '15.12.2026',
      usdUzsIsStale: false,
      lastManualUsdUzs: null,
      updatedAt: '2026-12-15T10:00:00.000Z',
    });

    draft.title = 'Контрольная поставка PRD';
    draft.shipmentDate = '2026-12-15';
    draft.cargoRateRaw = '120';
    draft.items = [
      {
        id: 'prd-ui-1',
        productId: null,
        supplierId: null,
        productName: 'Кроссовки',
        categoryName: 'Обувь',
        supplierName: 'Поставщик А',
        boxesCountRaw: '10',
        unitsPerBoxRaw: '20',
        boxLengthRaw: '50',
        boxWidthRaw: '40',
        boxHeightRaw: '40',
        boxCbmRaw: '0.08',
        isManualCbmOverride: false,
        priceCurrency: 'CNY',
        priceValueRaw: '58.00',
      },
      {
        id: 'prd-ui-2',
        productId: null,
        supplierId: null,
        productName: 'Рюкзак',
        categoryName: 'Аксессуары',
        supplierName: 'Поставщик Б',
        boxesCountRaw: '5',
        unitsPerBoxRaw: '24',
        boxLengthRaw: '',
        boxWidthRaw: '',
        boxHeightRaw: '',
        boxCbmRaw: '0.24',
        isManualCbmOverride: false,
        priceCurrency: 'USD',
        priceValueRaw: '5.00', // 5.00 USD * 7.25 = 36.25 CNY без промежуточного округления
      },
    ];
    draft.expenses = [
      { id: 'e-cny', title: 'Упаковка', amountRaw: '145', currency: 'CNY' },
      { id: 'e-usd', title: 'Страховка', amountRaw: '15', currency: 'USD' },
      { id: 'e-uzs', title: 'Разгрузка', amountRaw: '183000', currency: 'UZS' },
    ];

    const live = computeDraftCalculation(draft);
    expect(live.calculation).not.toBeNull();
    const calc = live.calculation!;

    expect(calc.totalsDisplay.totalCbmCard.toFixed(3)).toBe('2.000');
    expect(calc.totalsDisplay.totalCostUsd.toFixed(2)).toBe('2490.00');
    expect(calc.totalsDisplay.totalCostUzs.toFixed(0)).toBe('30378000');

    expect(calc.items[0].displayUnitPrices.purchaseCny?.toFixed(2)).toBe('58.00');
    expect(calc.items[0].displayUnitPrices.purchaseUsd?.toFixed(2)).toBe('8.00');
    expect(calc.items[0].displayUnitPrices.landedUsd?.toFixed(2)).toBe('8.58');
    expect(calc.items[0].displayUnitPrices.landedUzs?.toFixed(0)).toBe('104676');

    expect(calc.items[1].displayUnitPrices.purchaseCny?.toFixed(2)).toBe('36.25');
    expect(calc.items[1].displayUnitPrices.purchaseUsd?.toFixed(2)).toBe('5.00');
    expect(calc.items[1].displayUnitPrices.landedUsd?.toFixed(2)).toBe('6.45');
    expect(calc.items[1].displayUnitPrices.landedUzs?.toFixed(0)).toBe('78690');

    // Сохранение через upsertShipment и создание ревизии v1
    const input = buildUpsertInputFromDraft(draft, 'saved');
    const saved = await upsertShipment(userId, input, db);
    expect(saved.revisions).toHaveLength(1);
    expect(saved.shipment.total_cost_usd).toBe('2490');
    expect(saved.shipment.total_cost_uzs).toBe('30378000');
  });

  it('сохраняет строгий порядок позиций и расходов после сохранения, перестановки и повторного открытия', async () => {
    const userId = 'user-order';
    const cat = await upsertCategory(userId, { name: 'Товары' }, db);
    const sup1 = await upsertSupplier(userId, { name: 'Поставщик Первый' }, db);
    const sup2 = await upsertSupplier(userId, { name: 'Поставщик Второй' }, db);

    const p1 = await upsertProduct(
      userId,
      {
        name: 'Товар Первый',
        categoryId: cat.id,
        defaultSupplierId: sup1.id,
        defaultUnitsPerBox: 10,
        defaultLengthCm: 40,
        defaultWidthCm: 30,
        defaultHeightCm: 25,
        defaultPriceCurrency: 'CNY',
        defaultPriceValue: '30',
      },
      db
    );
    const p2 = await upsertProduct(
      userId,
      {
        name: 'Товар Второй',
        categoryId: cat.id,
        defaultSupplierId: sup2.id,
        defaultUnitsPerBox: 20,
        defaultLengthCm: 50,
        defaultWidthCm: 40,
        defaultHeightCm: 30,
        defaultPriceCurrency: 'USD',
        defaultPriceValue: '4',
      },
      db
    );

    const catMap = new Map([[cat.id, cat]]);
    const supMap = new Map([
      [sup1.id, sup1],
      [sup2.id, sup2],
    ]);

    const draftItem1 = createDraftItemFromProduct(p1, catMap, supMap);
    const draftItem2 = createDraftItemFromProduct(p2, catMap, supMap);
    // Принудительно делаем UUID с обратным лексикографическим порядком, чтобы проверить sort_order
    draftItem1.id = 'zzzz-first-item';
    draftItem2.id = 'aaaa-second-item';

    const draft = buildInitialEditorDraft(userId, {
      cnyPerUsd: 7.2,
      cnyUsdUpdatedAt: null,
      uzsPerUsd: 12500,
      usdUzsSource: 'manual',
      usdUzsFetchedAt: null,
      usdUzsSourceDate: null,
      usdUzsIsStale: false,
      lastManualUsdUzs: 12500,
      updatedAt: null,
    });
    draft.title = 'Проверка порядка';
    draft.cargoRateRaw = '100';
    draft.items = [draftItem1, draftItem2];
    draft.expenses = [
      { id: 'zzzz-exp-1', title: 'Расход первый', amountRaw: '10', currency: 'USD' },
      { id: 'aaaa-exp-2', title: 'Расход второй', amountRaw: '72', currency: 'CNY' },
    ];

    const v1 = await upsertShipment(userId, buildUpsertInputFromDraft(draft, 'saved'), db);
    const reopenedV1 = await getShipmentDetails(userId, v1.shipment.id, { db });
    expect(reopenedV1!.items.map((i) => i.id)).toEqual(['zzzz-first-item', 'aaaa-second-item']);
    expect(reopenedV1!.items[0].box_length_cm).toBe(40);
    expect(reopenedV1!.items[1].input_price_currency).toBe('USD');
    expect(reopenedV1!.items[1].input_price_value).toBe('4');
    expect(reopenedV1!.expenses.map((e) => e.id)).toEqual(['zzzz-exp-1', 'aaaa-exp-2']);

    // Меняем порядок местами, сохраняем v2 и проверяем новую ревизию и неизменность v1
    const editDraft = buildEditorDraftFromShipment(
      userId,
      reopenedV1!.shipment,
      reopenedV1!.items,
      reopenedV1!.expenses
    );
    editDraft.items = [editDraft.items[1], editDraft.items[0]];
    editDraft.expenses = [editDraft.expenses[1], editDraft.expenses[0]];

    await upsertShipment(userId, buildUpsertInputFromDraft(editDraft, 'saved'), db);
    const reopenedV2 = await getShipmentDetails(userId, v1.shipment.id, { db });
    expect(reopenedV2!.items.map((i) => i.id)).toEqual(['aaaa-second-item', 'zzzz-first-item']);
    expect(reopenedV2!.expenses.map((e) => e.id)).toEqual(['aaaa-exp-2', 'zzzz-exp-1']);

    const revs = await listShipmentRevisions(userId, v1.shipment.id, { db });
    expect(revs).toHaveLength(2);
    const snap1 = parseShipmentRevisionSnapshot(revs[1]);
    expect(snap1.items.map((i) => i.id)).toEqual(['zzzz-first-item', 'aaaa-second-item']);
  });

  it('восстанавливает незавершённый ввод и изолирует черновик редактора и поиск по user_id', async () => {
    const userA = 'user-draft-a';
    const userB = 'user-draft-b';

    const draft = buildInitialEditorDraft(userA, {
      cnyPerUsd: 7.25,
      cnyUsdUpdatedAt: null,
      uzsPerUsd: 12800,
      usdUzsSource: 'manual',
      usdUzsFetchedAt: null,
      usdUzsSourceDate: null,
      usdUzsIsStale: false,
      lastManualUsdUzs: 12800,
      updatedAt: null,
    });
    draft.title = 'Незавершённая партия';
    draft.items[0].productName = 'Тестовая позиция';
    draft.items[0].boxesCountRaw = '3';
    draft.items[0].unitsPerBoxRaw = '15';
    draft.items[0].boxCbmRaw = '0.06';
    draft.items[0].priceValueRaw = '42';

    await saveShipmentEditorDraft(userA, draft, db);
    expect(await loadShipmentEditorDraft(userB, db)).toBeNull();

    const restored = await loadShipmentEditorDraft(userA, db);
    expect(restored?.title).toBe('Незавершённая партия');
    expect(restored?.items[0].productName).toBe('Тестовая позиция');

    // Сохраняем как черновик в таблицу shipments и проверяем поиск/фильтрацию списка
    const savedDraft = await upsertShipment(userA, buildUpsertInputFromDraft(restored!, 'draft'), db);
    await clearShipmentEditorDraft(userA, db);
    expect(await loadShipmentEditorDraft(userA, db)).toBeNull();

    const shipmentsA = await listShipments(userA, { db });
    const itemsA = await db.shipment_items.where('user_id').equals(userA).toArray();
    const revsA = await db.shipment_revisions.where('user_id').equals(userA).toArray();
    const summaries = buildShipmentSummaries(shipmentsA, itemsA, revsA);

    expect(summaries).toHaveLength(1);
    expect(summaries[0].shipment.id).toBe(savedDraft.shipment.id);
    expect(
      filterShipmentSummaries(summaries, { searchQuery: 'тестовая', statusFilter: 'draft' })
    ).toHaveLength(1);
    expect(
      filterShipmentSummaries(summaries, { searchQuery: '', statusFilter: 'saved' })
    ).toHaveLength(0);

    // Проверка точной конвертации цены из UZS в CNY без округления
    const exactUzsToCny = convertItemPriceToCnyExact('128000', 'UZS', '7.25', '12800');
    expect(exactUzsToCny).toBe('72.5');
  });
});
