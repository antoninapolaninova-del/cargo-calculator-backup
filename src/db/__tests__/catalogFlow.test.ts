import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FILTER_ALL,
  FILTER_NONE,
  filterCategories,
  filterProducts,
  filterSuppliers,
  resolveProductDisplayPrice,
} from '../../utils/catalogFilter';
import { calculateUnitBoxCbm } from '../../utils/cbm';
import { CargoDatabase } from '../cargoDb';
import {
  listCategories,
  listProducts,
  listSuppliers,
  softDeleteCategory,
  softDeleteProduct,
  softDeleteSupplier,
  upsertCategory,
  upsertProduct,
  upsertSupplier,
} from '../catalogRepo';

let dbName: string;
let db: CargoDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dbName = `cargo_stage6_3_test_${Date.now()}_${seq}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

describe('Подэтап 6.3: Справочники, габариты CBM, валюта цены, поиск и фильтрация', () => {
  it('сохраняет товар с габаритами Д×Ш×В, авторасчётом CBM, валютой закупки и примечаниями', async () => {
    const userId = 'user-catalog-1';
    const category = await upsertCategory(userId, { name: 'Электроника' }, db);
    const supplier = await upsertSupplier(
      userId,
      { name: 'Шэньчжэнь Лайтинг', contactInfo: 'WeChat: sz_light', notes: 'Рынок Хуацянбэй' },
      db
    );

    const expectedCbm = calculateUnitBoxCbm(60, 40, 30);
    expect(expectedCbm).toBeCloseTo(0.072, 6);

    const product = await upsertProduct(
      userId,
      {
        name: 'Светодиодная лампа',
        categoryId: category.id,
        defaultSupplierId: supplier.id,
        defaultUnitsPerBox: 25,
        defaultLengthCm: 60,
        defaultWidthCm: 40,
        defaultHeightCm: 30,
        defaultPriceCurrency: 'USD',
        defaultPriceValue: '12.50',
        notes: 'Хрупкий груз, двойной картон',
      },
      db
    );

    expect(product.default_box_cbm).toBe('0.072');
    expect(product.default_length_cm).toBe(60);
    expect(product.default_width_cm).toBe(40);
    expect(product.default_height_cm).toBe(30);
    expect(product.default_price_currency).toBe('USD');
    expect(product.default_price_value).toBe('12.5');
    expect(product.default_price_cny).toBeNull();
    expect(product.notes).toBe('Хрупкий груз, двойной картон');

    const displayPrice = resolveProductDisplayPrice(product);
    expect(displayPrice).toEqual({ amount: 12.5, currency: 'USD' });

    // Редактирование с переводом валюты в CNY
    const updated = await upsertProduct(
      userId,
      {
        id: product.id,
        name: 'Светодиодная лампа Pro',
        categoryId: category.id,
        defaultSupplierId: supplier.id,
        defaultUnitsPerBox: 30,
        defaultLengthCm: 50,
        defaultWidthCm: 40,
        defaultHeightCm: 40,
        defaultPriceCurrency: 'CNY',
        defaultPriceValue: '88.40',
        notes: 'Обновлённая упаковка',
      },
      db
    );

    expect(updated.version).toBe(2);
    expect(updated.default_box_cbm).toBe('0.08');
    expect(updated.default_price_currency).toBe('CNY');
    expect(updated.default_price_value).toBe('88.4');
    expect(updated.default_price_cny).toBe('88.4');
    expect(updated.notes).toBe('Обновлённая упаковка');
  });

  it('валидирует неполные габариты, отрицательные числа и пустые поля', async () => {
    const userId = 'user-catalog-val';

    await expect(
      upsertProduct(
        userId,
        {
          name: 'Короб без высоты',
          defaultUnitsPerBox: 10,
          defaultLengthCm: 50,
          defaultWidthCm: 40,
        },
        db
      )
    ).rejects.toThrow();

    await expect(
      upsertProduct(
        userId,
        {
          name: 'Отрицательный габарит',
          defaultUnitsPerBox: 10,
          defaultLengthCm: -10,
          defaultWidthCm: 20,
          defaultHeightCm: 30,
          defaultBoxCbm: 0.01,
        },
        db
      )
    ).rejects.toThrow();

    await expect(
      upsertProduct(
        userId,
        {
          name: 'Без CBM и габаритов',
          defaultUnitsPerBox: 5,
        },
        db
      )
    ).rejects.toThrow();
  });

  it('фильтрует и ищет товары по названию, категории, поставщику и примечаниям с изоляцией user_id', async () => {
    const userA = 'user-a';
    const userB = 'user-b';

    const catShoes = await upsertCategory(userA, { name: 'Обувь' }, db);
    const catTextiles = await upsertCategory(userA, { name: 'Текстиль' }, db);
    const supGz = await upsertSupplier(
      userA,
      { name: 'Гуанчжоу Обувь', contactInfo: '+86 135 1111 2222', notes: 'Быстрая отгрузка' },
      db
    );
    const supYiwu = await upsertSupplier(
      userA,
      { name: 'Иу Рынок', contactInfo: 'WeChat: yiwu_mkt', notes: 'Мелкий опт' },
      db
    );

    await upsertCategory(userB, { name: 'Чужая категория' }, db);
    await upsertSupplier(userB, { name: 'Чужой поставщик' }, db);
    await upsertProduct(
      userB,
      {
        name: 'Чужой товар',
        defaultUnitsPerBox: 1,
        defaultBoxCbm: 0.05,
      },
      db
    );

    const p1 = await upsertProduct(
      userA,
      {
        name: 'Кроссовки беговые',
        categoryId: catShoes.id,
        defaultSupplierId: supGz.id,
        defaultUnitsPerBox: 12,
        defaultBoxCbm: 0.09,
        defaultPriceCurrency: 'CNY',
        defaultPriceValue: 75,
        notes: 'Белая подошва',
      },
      db
    );

    const p2 = await upsertProduct(
      userA,
      {
        name: 'Плед микрофибра',
        categoryId: catTextiles.id,
        defaultSupplierId: supYiwu.id,
        defaultUnitsPerBox: 20,
        defaultBoxCbm: 0.14,
        defaultPriceCurrency: 'USD',
        defaultPriceValue: 6.5,
        notes: 'Вакуумная упаковка',
      },
      db
    );

    const p3 = await upsertProduct(
      userA,
      {
        name: 'Аксессуар универсальный',
        categoryId: null,
        defaultSupplierId: null,
        defaultUnitsPerBox: 50,
        defaultBoxCbm: 0.03,
      },
      db
    );

    const categoriesA = await listCategories(userA, { db });
    const suppliersA = await listSuppliers(userA, { db });
    const productsA = await listProducts(userA, { db });

    expect(categoriesA).toHaveLength(2);
    expect(suppliersA).toHaveLength(2);
    expect(productsA).toHaveLength(3);

    const catMap = new Map(categoriesA.map((c) => [c.id, c.name]));
    const supMap = new Map(suppliersA.map((s) => [s.id, s.name]));

    // Фильтр по категории и "Без категории"
    expect(
      filterProducts(productsA, {
        searchQuery: '',
        categoryFilter: catShoes.id,
        supplierFilter: FILTER_ALL,
        categoryNameById: catMap,
        supplierNameById: supMap,
      }).map((p) => p.id)
    ).toEqual([p1.id]);

    expect(
      filterProducts(productsA, {
        searchQuery: '',
        categoryFilter: FILTER_NONE,
        supplierFilter: FILTER_ALL,
        categoryNameById: catMap,
        supplierNameById: supMap,
      }).map((p) => p.id)
    ).toEqual([p3.id]);

    // Фильтр по поставщику и "Без поставщика"
    expect(
      filterProducts(productsA, {
        searchQuery: '',
        categoryFilter: FILTER_ALL,
        supplierFilter: supYiwu.id,
        categoryNameById: catMap,
        supplierNameById: supMap,
      }).map((p) => p.id)
    ).toEqual([p2.id]);

    expect(
      filterProducts(productsA, {
        searchQuery: '',
        categoryFilter: FILTER_ALL,
        supplierFilter: FILTER_NONE,
        categoryNameById: catMap,
        supplierNameById: supMap,
      }).map((p) => p.id)
    ).toEqual([p3.id]);

    // Поиск по примечаниям, поставщику и категории
    expect(
      filterProducts(productsA, {
        searchQuery: 'вакуумная',
        categoryFilter: FILTER_ALL,
        supplierFilter: FILTER_ALL,
        categoryNameById: catMap,
        supplierNameById: supMap,
      }).map((p) => p.id)
    ).toEqual([p2.id]);

    expect(
      filterProducts(productsA, {
        searchQuery: 'гуанчжоу',
        categoryFilter: FILTER_ALL,
        supplierFilter: FILTER_ALL,
        categoryNameById: catMap,
        supplierNameById: supMap,
      }).map((p) => p.id)
    ).toEqual([p1.id]);

    expect(filterSuppliers(suppliersA, 'yiwu_mkt').map((s) => s.id)).toEqual([supYiwu.id]);
    expect(filterCategories(categoriesA, 'текст').map((c) => c.id)).toEqual([catTextiles.id]);

    // Мягкое удаление скрывает записи только у активного пользователя
    await softDeleteProduct(userA, p3.id, db);
    await softDeleteSupplier(userA, supYiwu.id, db);
    await softDeleteCategory(userA, catTextiles.id, db);

    expect(await listProducts(userA, { db })).toHaveLength(2);
    expect(await listSuppliers(userA, { db })).toHaveLength(1);
    expect(await listCategories(userA, { db })).toHaveLength(1);
    expect(await listProducts(userB, { db })).toHaveLength(1);
  });
});
