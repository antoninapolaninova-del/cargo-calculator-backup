import { z } from 'zod';

export const currencyCodeSchema = z.enum(['CNY', 'USD', 'UZS']);
export const usdUzsSourceSchema = z.enum(['cbu', 'market', 'manual']);
export const shipmentStatusSchema = z.enum(['draft', 'saved']);

const nonNegativeNumber = (label: string) =>
  z
    .number({ message: `${label}: требуется число` })
    .finite(`${label}: недопустимое число`)
    .min(0, `${label}: не может быть отрицательным`);

const positiveNumber = (label: string) =>
  z
    .number({ message: `${label}: требуется число` })
    .finite(`${label}: недопустимое число`)
    .gt(0, `${label}: должно быть строго больше 0`);

const nonNegativeInt = (label: string) =>
  z
    .number({ message: `${label}: требуется целое число` })
    .int(`${label}: должно быть целым числом`)
    .min(0, `${label}: не может быть отрицательным`);

const positiveInt = (label: string) =>
  z
    .number({ message: `${label}: требуется целое число` })
    .int(`${label}: должно быть целым числом`)
    .min(1, `${label}: должно быть больше 0`);

export const userIdSchema = z
  .string({ message: 'Идентификатор пользователя обязателен' })
  .trim()
  .min(1, 'Идентификатор пользователя не может быть пустым');

export const categorySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, 'Укажите название категории'),
});

export const supplierSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, 'Укажите название поставщика'),
  contactInfo: z.string().trim().optional().default(''),
  notes: z.string().trim().optional().default(''),
});

export const productSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, 'Укажите название товара'),
  categoryId: z.string().trim().optional().nullable(),
  categoryName: z.string().trim().optional().nullable(),
  defaultSupplierId: z.string().trim().optional().nullable(),
  defaultUnitsPerBox: nonNegativeInt('Количество единиц в упаковке'),
  defaultBoxCbm: nonNegativeNumber('CBM упаковки'),
  defaultPriceCny: nonNegativeNumber('Ориентировочная цена (CNY)').optional().nullable(),
  defaultPriceCurrency: currencyCodeSchema.optional().default('CNY'),
  defaultPriceValue: nonNegativeNumber('Закупочная цена').optional().nullable(),
  defaultLengthCm: positiveNumber('Длина упаковки (см)').optional().nullable(),
  defaultWidthCm: positiveNumber('Ширина упаковки (см)').optional().nullable(),
  defaultHeightCm: positiveNumber('Высота упаковки (см)').optional().nullable(),
  default_sku: z.string().trim().optional().nullable(),
  default_weight_kg: nonNegativeNumber('Вес упаковки (кг)').optional().nullable(),
  notes: z.string().trim().optional().default(''),
});

export const localProfileSchema = z.object({
  id: userIdSchema,
  email: z.string().trim().min(1, 'Укажите email профиля'),
  fullName: z.string().trim().nullable().optional().default(null),
  planTier: z.enum(['free', 'pro']).default('free'),
  lastManualCnyUsd: positiveNumber('Курс CNY/USD').nullable().optional().default(null),
  lastManualUsdUzs: positiveNumber('Курс USD/UZS').nullable().optional().default(null),
  defaultUsdUzsSource: usdUzsSourceSchema.default('manual'),
});

export const shipmentExpenseSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1, 'Укажите название статьи расхода'),
  amount: nonNegativeNumber('Сумма расхода'),
  currency: currencyCodeSchema,
});

export const shipmentItemDraftSchema = z.object({
  id: z.string().min(1),
  productId: z.string().optional().nullable(),
  supplierId: z.string().optional().nullable(),
  productName: z.string().trim().default(''),
  categoryName: z.string().trim().optional().nullable(),
  supplierName: z.string().trim().optional().nullable(),
  boxesCount: nonNegativeInt('Количество коробок'),
  unitsPerBox: nonNegativeInt('Штук в коробке'),
  boxCbm: nonNegativeNumber('Кубатура коробки (CBM)'),
  unitPriceCny: nonNegativeNumber('Закупочная цена (CNY)'),
});

export const shipmentItemSavedSchema = z
  .object({
    id: z.string().min(1),
    productId: z.string().optional().nullable(),
    supplierId: z.string().optional().nullable(),
    productName: z.string().trim().min(1, 'Укажите название товара в позиции'),
    categoryName: z.string().trim().optional().nullable(),
    supplierName: z.string().trim().optional().nullable(),
    boxesCount: positiveInt('Количество коробок'),
    unitsPerBox: positiveInt('Штук в коробке'),
    boxCbm: positiveNumber('Кубатура коробки (CBM)'),
    unitPriceCny: nonNegativeNumber('Закупочная цена (CNY)'),
  })
  .superRefine((item, ctx) => {
    if (item.boxesCount * item.unitsPerBox <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Общее количество штук в позиции должно быть больше 0',
        path: ['unitsPerBox'],
      });
    }
    if (item.boxesCount * item.boxCbm <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Объём позиции в CBM должен быть больше 0',
        path: ['boxCbm'],
      });
    }
  });

export const shipmentDraftSchema = z.object({
  id: z.string().min(1),
  status: z.literal('draft'),
  title: z.string().trim().default(''),
  shipmentDate: z.string().optional().nullable(),
  cargoRatePerCbm: nonNegativeNumber('Тариф карго (USD/CBM)').default(0),
  cnyUsdRate: positiveNumber('Курс CNY/USD').nullable().optional(),
  cnyUsdUpdatedAt: z.string().nullable().optional(),
  usdUzsRate: positiveNumber('Курс USD/UZS').nullable().optional(),
  usdUzsSource: usdUzsSourceSchema.default('manual'),
  usdUzsFetchedAt: z.string().nullable().optional(),
  items: z.array(shipmentItemDraftSchema).default([]),
  expenses: z.array(shipmentExpenseSchema).default([]),
  notes: z.string().optional().default(''),
});

export const shipmentSavedSchema = z
  .object({
    id: z.string().min(1),
    status: z.literal('saved'),
    title: z.string().trim().min(1, 'Укажите название или номер поставки'),
    shipmentDate: z.string().min(1, 'Укажите дату поставки').optional().nullable(),
    cargoRatePerCbm: nonNegativeNumber('Тариф карго (USD/CBM)'),
    cnyUsdRate: positiveNumber('Курс CNY/USD'),
    cnyUsdUpdatedAt: z.string().nullable().optional(),
    usdUzsRate: positiveNumber('Курс USD/UZS'),
    usdUzsSource: usdUzsSourceSchema,
    usdUzsFetchedAt: z.string().nullable().optional(),
    items: z
      .array(shipmentItemSavedSchema)
      .min(1, 'Добавьте хотя бы одну позицию товара для сохранения поставки'),
    expenses: z.array(shipmentExpenseSchema).default([]),
    notes: z.string().optional().default(''),
  })
  .superRefine((shipment, ctx) => {
    const totalCbm = shipment.items.reduce(
      (sum, item) => sum + item.boxesCount * item.boxCbm,
      0
    );
    if (totalCbm <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Суммарный объём поставки (CBM) должен быть строго больше 0',
        path: ['items'],
      });
    }
  });

export const shipmentSchema = z.discriminatedUnion('status', [
  shipmentDraftSchema,
  shipmentSavedSchema,
]);

export type ShipmentDraftInput = z.infer<typeof shipmentDraftSchema>;
export type ShipmentSavedInput = z.infer<typeof shipmentSavedSchema>;
