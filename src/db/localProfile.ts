import { localProfileSchema, userIdSchema } from '../core/validation';
import type { ExchangeRates } from '../types/cargo';
import {
  cargoDb,
  DEFAULT_LOCAL_PROFILE_EMAIL,
  DEFAULT_LOCAL_USER_ID,
  type CargoDatabase,
  type DbProfile,
} from './cargoDb';

export async function ensureLocalProfile(
  db: CargoDatabase = cargoDb,
  seedRates?: ExchangeRates
): Promise<DbProfile> {
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.profiles, db.workspace_settings], async () => {
    const activeSetting = await db.workspace_settings.get('active_user_id');
    const candidateId =
      activeSetting && activeSetting.key === 'active_user_id' && activeSetting.value.trim() !== ''
        ? activeSetting.value.trim()
        : DEFAULT_LOCAL_USER_ID;

    let profile = await db.profiles.get(candidateId);
    if (!profile) {
      const existingAny = await db.profiles.toCollection().first();
      if (existingAny) {
        profile = existingAny;
      }
    }

    if (!profile) {
      const validated = localProfileSchema.parse({
        id: candidateId,
        email: DEFAULT_LOCAL_PROFILE_EMAIL,
        fullName: 'Локальный профиль',
        planTier: 'free',
        lastManualCnyUsd: seedRates?.cnyPerUsd ?? null,
        lastManualUsdUzs: seedRates?.lastManualUsdUzs ?? null,
        defaultUsdUzsSource: seedRates?.usdUzsSource ?? 'manual',
      });

      profile = {
        id: validated.id,
        email: validated.email,
        full_name: validated.fullName ?? null,
        plan_tier: validated.planTier,
        last_manual_cny_usd: validated.lastManualCnyUsd ?? null,
        last_manual_usd_uzs: validated.lastManualUsdUzs ?? null,
        default_usd_uzs_source: validated.defaultUsdUzsSource,
        version: 1,
        created_at: nowIso,
        updated_at: nowIso,
      };
      await db.profiles.put(profile);
    }

    if (
      !activeSetting ||
      activeSetting.key !== 'active_user_id' ||
      activeSetting.value !== profile.id
    ) {
      await db.workspace_settings.put({
        key: 'active_user_id',
        value: profile.id,
        updated_at: nowIso,
      });
    }

    return profile;
  });
}

export async function getActiveUserId(db: CargoDatabase = cargoDb): Promise<string> {
  const activeSetting = await db.workspace_settings.get('active_user_id');
  if (
    activeSetting &&
    activeSetting.key === 'active_user_id' &&
    activeSetting.value.trim() !== ''
  ) {
    const existingProfile = await db.profiles.get(activeSetting.value.trim());
    if (existingProfile) {
      return existingProfile.id;
    }
  }

  const profile = await ensureLocalProfile(db);
  return userIdSchema.parse(profile.id);
}

export async function syncLocalProfileRates(
  userId: string,
  rates: ExchangeRates,
  db: CargoDatabase = cargoDb
): Promise<DbProfile> {
  const validUserId = userIdSchema.parse(userId);
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.profiles, db.workspace_settings], async () => {
    const current = (await db.profiles.get(validUserId)) ?? (await ensureLocalProfile(db, rates));
    const updated: DbProfile = {
      ...current,
      last_manual_cny_usd: rates.cnyPerUsd,
      last_manual_usd_uzs: rates.lastManualUsdUzs,
      default_usd_uzs_source: rates.usdUzsSource,
      version: current.version + 1,
      updated_at: nowIso,
    };
    await db.profiles.put(updated);
    return updated;
  });
}

/**
 * Безопасный выход из активной локальной сессии без удаления сохранённых данных
 * и без изменения исторических snapshots. Очищает указатель активной сессии
 * и глобальное зеркало exchange_rates, исключая утечку данных между профилями.
 */
export async function safeLogoutLocalSession(db: CargoDatabase = cargoDb): Promise<void> {
  await db.transaction('rw', [db.workspace_settings], async () => {
    await db.workspace_settings.delete('active_user_id');
    await db.workspace_settings.delete('exchange_rates');
  });
}

/**
 * Переключает активный локальный профиль с изоляцией курсов и данных по user_id.
 */
export async function switchLocalProfile(
  targetUserId: string,
  options: { email?: string; fullName?: string | null } = {},
  db: CargoDatabase = cargoDb
): Promise<DbProfile> {
  const validUserId = userIdSchema.parse(targetUserId);
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.profiles, db.workspace_settings], async () => {
    let profile = await db.profiles.get(validUserId);
    if (!profile) {
      const validated = localProfileSchema.parse({
        id: validUserId,
        email: options.email ?? `${validUserId}@cargo-calculator.offline`,
        fullName: options.fullName ?? 'Локальный профиль',
        planTier: 'free',
        lastManualCnyUsd: null,
        lastManualUsdUzs: null,
        defaultUsdUzsSource: 'manual',
      });
      profile = {
        id: validated.id,
        email: validated.email,
        full_name: validated.fullName ?? null,
        plan_tier: validated.planTier,
        last_manual_cny_usd: validated.lastManualCnyUsd ?? null,
        last_manual_usd_uzs: validated.lastManualUsdUzs ?? null,
        default_usd_uzs_source: validated.defaultUsdUzsSource,
        version: 1,
        created_at: nowIso,
        updated_at: nowIso,
      };
      await db.profiles.put(profile);
    }

    await db.workspace_settings.put({
      key: 'active_user_id',
      value: profile.id,
      updated_at: nowIso,
    });

    const byUserRow = await db.workspace_settings.get('exchange_rates_by_user');
    const userRates =
      byUserRow && byUserRow.key === 'exchange_rates_by_user'
        ? byUserRow.value[profile.id]
        : undefined;
    if (userRates) {
      await db.workspace_settings.put({
        key: 'exchange_rates',
        value: userRates,
        updated_at: nowIso,
      });
    } else {
      await db.workspace_settings.delete('exchange_rates');
    }

    return profile;
  });
}
