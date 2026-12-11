import {
  personName,
  acceptJob,
  confirmJobPickup,
  declineJob,
  driverArrived,
  driverAtPickup,
  driverDeparted,
  DomainError,
  formatGhs,
  getJob,
  jobSummary,
  listJobsForDriver,
  listOffersForDriver,
  listRegions,
  listVehicleClasses,
  registerDriver,
  releaseJob,
  t,
  type I18nText,
} from '@ftm/core';
import type { UssdScreen } from '../machine';
import { invalid, listLines, pageKeys, paginate, parseSelection } from './common';

/** Job offers on one screen (each line is about 40 characters); 9 shows the rest. */
const OFFERS_PER_PAGE = 3;

// ---- Registration ----

export const driverRegName: UssdScreen = {
  key: 'driver_reg_name',
  render: () => [{ key: 'ussd.driver.reg.name' }],
  handleInput: (input, ctx) => {
    const name = personName(input);
    if (!name) return { error: { key: 'ussd.reg.nameInvalid' } };
    ctx.data.drvName = name;
    ctx.data.drvRegionPage = 0;
    return { next: 'driver_reg_region' };
  },
};

export const driverRegRegion: UssdScreen = {
  key: 'driver_reg_region',
  render: (ctx) => {
    const { pageItems, hasMore, page } = paginate(listRegions(), (ctx.data.drvRegionPage as number) ?? 0);
    return [
      { key: 'ussd.driver.reg.region' },
      ...listLines(
        pageItems.map((r) => t(ctx.locale, r.nameKey)),
        { hasMore, back: page > 0 }, // 0 goes back a page: a region skipped past stays in reach
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const regions = listRegions();
    const { pageItems, hasMore, start } = paginate(regions, (ctx.data.drvRegionPage as number) ?? 0);
    if (pageKeys(input, ctx, 'drvRegionPage', hasMore) === 'turned') return { next: 'driver_reg_region' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.drvRegion = regions[idx]!.code;
    return { next: 'driver_reg_vehicle' };
  },
};

export const driverRegVehicle: UssdScreen = {
  key: 'driver_reg_vehicle',
  render: async (ctx) => [
    { key: 'ussd.driver.reg.vehicle' },
    ...listLines(
      (await listVehicleClasses()).map((v) => t(ctx.locale, v.nameKey)),
      { hasMore: false, back: false },
    ),
  ],
  handleInput: async (input, ctx) => {
    const classes = await listVehicleClasses();
    const idx = parseSelection(input, classes.length, 0);
    if (idx === null) return invalid();
    ctx.data.drvVehicle = classes[idx]!.code;
    return { next: 'driver_reg_pin' };
  },
};

export const driverRegPin: UssdScreen = {
  key: 'driver_reg_pin',
  render: () => [{ key: 'ussd.driver.reg.pin' }],
  handleInput: (input, ctx) => {
    if (!/^\d{4}$/.test(input)) return { error: { key: 'ussd.driver.reg.pinInvalid' } };
    ctx.data.drvPin = input;
    return { next: 'driver_reg_confirm' };
  },
};

export const driverRegConfirm: UssdScreen = {
  key: 'driver_reg_confirm',
  render: (ctx) => [
    {
      key: 'ussd.driver.reg.confirm',
      params: {
        name: String(ctx.data.drvName),
        vehicle: t(ctx.locale, `vehicle.${String(ctx.data.drvVehicle)}`),
        region: t(ctx.locale, `region.${String(ctx.data.drvRegion)}`),
      },
    },
    { key: 'ussd.common.confirm' },
    { key: 'ussd.common.cancel' },
  ],
  handleInput: async (input, ctx) => {
    if (input === '2') return { end: [{ key: 'ussd.common.cancelled' }] };
    if (input !== '1') return invalid();
    try {
      const driver = await registerDriver({
              phone: ctx.phone,
              name: String(ctx.data.drvName),
              regionCode: String(ctx.data.drvRegion),
              vehicleClassCode: String(ctx.data.drvVehicle),
              pin: String(ctx.data.drvPin),
              locale: typeof ctx.data.locale === 'string' ? ctx.data.locale : undefined,
            });
      return { end: [{ key: 'ussd.driver.reg.done', params: { name: driver.name } }] };
    } catch (err) {
      if (err instanceof DomainError && (err.code === 'DRIVER_EXISTS' || err.code === 'ROLE_TAKEN')) {
        return { end: [{ key: 'ussd.driver.reg.exists' }] };
      }
      throw err;
    }
  },
};

// ---- Home + jobs ----

export const driverHome: UssdScreen = {
  key: 'driver_home',
  render: async (ctx) => {
    const offers = ctx.driver ? (await listOffersForDriver(ctx.driver.id)).length : 0;
    const lines: I18nText[] = [
      { key: 'ussd.driver.home.title' },
      { key: 'ussd.driver.home.hello', params: { name: ctx.driver?.name ?? '' } },
      { key: 'ussd.driver.home.offers', params: { badge: offers > 0 ? ` (${offers})` : '' } },
      { key: 'ussd.driver.home.job' },
      { key: 'ussd.driver.home.payments' },
      { key: 'ussd.driver.home.language' }, // fills the menu's dead key 4
      { key: 'ussd.home.prices' },
      { key: 'ussd.driver.home.report' },
    ];
    return lines;
  },
  handleInput: (input, ctx) => {
    switch (input) {
      case '1':
        ctx.data.drvOffersPage = 0;
        return { next: 'driver_offers' };
      case '2':
        return { next: 'driver_active' };
      case '3':
        return { next: 'driver_payments' };
      case '4':
        return { next: 'lang_settings' };
      case '5':
        ctx.data.pricesPage = 0;
        return { next: 'prices_commodity' };
      case '6':
        return { next: 'report_what' };
      default:
        return invalid();
    }
  },
};

export const driverOffers: UssdScreen = {
  key: 'driver_offers',
  render: async (ctx) => {
    if (!ctx.driver) return [{ key: 'ussd.driver.offers.none' }, { key: 'ussd.common.back' }];
    const offers = await listOffersForDriver(ctx.driver.id);
    ctx.data.drvOfferJobIds = offers.map((o) => o.jobId);
    if (offers.length === 0) return [{ key: 'ussd.driver.offers.none' }, { key: 'ussd.common.back' }];
    const { pageItems, hasMore, page } = paginate(offers, (ctx.data.drvOffersPage as number) ?? 0, OFFERS_PER_PAGE);
    ctx.data.drvOffersPage = page;
    return [
      { key: 'ussd.driver.offers.title' },
      ...listLines(
        await Promise.all(pageItems.map(async (o) => {
                    const { quantityKg } = await jobSummary(o.job);
                    return t(ctx.locale, 'ussd.driver.offers.item', {
                      code: o.job.jobCode,
                      kg: quantityKg,
                      km: o.job.distanceKm,
                      fee: formatGhs(o.job.quoteAmount),
                    });
                  })),
        { hasMore },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const jobIds = (ctx.data.drvOfferJobIds as string[]) ?? [];
    const { pageItems, hasMore, start } = paginate(jobIds, (ctx.data.drvOffersPage as number) ?? 0, OFFERS_PER_PAGE);
    const turn = pageKeys(input, ctx, 'drvOffersPage', hasMore);
    if (turn === 'leave') return { next: 'driver_home' };
    if (turn) return { next: 'driver_offers' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.drvJobId = jobIds[idx];
    return { next: 'driver_offer_detail' };
  },
};

export const driverOfferDetail: UssdScreen = {
  key: 'driver_offer_detail',
  render: async (ctx) => {
    const job = await getJob(String(ctx.data.drvJobId));
    const { commodityCode, quantityKg } = await jobSummary(job);
    return [
      {
        key: 'ussd.driver.offer.detail',
        params: {
          code: job.jobCode,
          kg: quantityKg,
          commodity: t(ctx.locale, `commodity.${commodityCode}`),
          km: job.distanceKm,
          fee: formatGhs(job.quoteAmount),
        },
      },
      { key: 'ussd.offer.accept' },
      { key: 'ussd.offer.decline' },
      { key: 'ussd.common.back' },
    ];
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'driver_offers' };
    if (!ctx.driver) return invalid();
    const jobId = String(ctx.data.drvJobId);
    if (input === '1') {
      try {
        const job = await acceptJob(jobId, ctx.driver.id);
        return { end: [{ key: 'ussd.driver.offer.accepted', params: { code: job.jobCode, fee: formatGhs(job.quoteAmount) } }] };
      } catch (err) {
        if (err instanceof DomainError && ['OFFER_EXPIRED', 'JOB_GONE', 'DRIVER_UNAVAILABLE'].includes(err.code)) {
          return { end: [{ key: 'ussd.offer.expired' }] };
        }
        throw err;
      }
    }
    if (input === '2') {
      await declineJob(jobId, ctx.driver.id);
      return { end: [{ key: 'ussd.driver.offer.declined' }] };
    }
    return invalid();
  },
};

export const driverActive: UssdScreen = {
  key: 'driver_active',
  render: async (ctx) => {
    if (!ctx.driver) return [{ key: 'ussd.driver.job.none' }, { key: 'ussd.common.back' }];
    const mine = await listJobsForDriver(ctx.driver.id);
    // The trip with something to do comes before one that is only waiting to be confirmed or paid.
    const active =
      mine.find((j) => ['ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD', 'PICKED_UP'].includes(j.state)) ?? mine.find((j) => ['ARRIVED', 'DELIVERED'].includes(j.state));
    ctx.data.drvActiveJobId = active?.id ?? null;
    if (!active) return [{ key: 'ussd.driver.job.none' }, { key: 'ussd.common.back' }];

    const lines: I18nText[] = [
      {
        key: 'ussd.driver.job.detail',
        params: {
          code: active.jobCode,
          status: t(ctx.locale, `ussd.jobstatus.${active.state}`),
          fee: formatGhs(active.quoteAmount),
        },
      },
    ];
    // Phase 3 (vision §10.4): each milestone a basic phone can confirm. "1"
    // stays "goods loaded", the key drivers already know.
    if (active.state === 'FUNDS_HELD') lines.push({ key: 'ussd.driver.job.pickup' }, { key: 'ussd.driver.job.atPickup' }, { key: 'ussd.driver.job.cannot' });
    if (active.state === 'PICKED_UP') lines.push({ key: 'ussd.driver.job.departed' }, { key: 'ussd.driver.job.arrived' });
    if (active.state === 'ARRIVED') lines.push({ key: 'ussd.driver.job.awaitDelivery' });
    lines.push({ key: 'ussd.common.back' });
    return lines;
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'driver_home' };
    if (!ctx.driver) return invalid();
    const jobId = ctx.data.drvActiveJobId as string | null;
    if (!jobId) return invalid();
    const job = await getJob(jobId);
    if (job.state === 'FUNDS_HELD' && input === '1') {
      await confirmJobPickup(jobId, ctx.driver.id);
      return { end: [{ key: 'ussd.driver.job.pickupDone', params: { code: job.jobCode } }] };
    }
    if (job.state === 'FUNDS_HELD' && input === '2') {
      await driverAtPickup(jobId, ctx.driver.id);
      return { end: [{ key: 'ussd.driver.job.atPickupDone', params: { code: job.jobCode } }] };
    }
    if (job.state === 'FUNDS_HELD' && input === '3') return { next: 'driver_release' };
    if (job.state === 'PICKED_UP' && input === '1') {
      await driverDeparted(jobId, ctx.driver.id);
      return { end: [{ key: 'ussd.driver.job.departedDone', params: { code: job.jobCode } }] };
    }
    if (job.state === 'PICKED_UP' && input === '2') {
      await driverArrived(jobId, ctx.driver.id);
      return { end: [{ key: 'ussd.driver.job.arrivedDone', params: { code: job.jobCode } }] };
    }
    return invalid();
  },
};

/** Giving a job back is asked twice: it counts against the driver. */
export const driverRelease: UssdScreen = {
  key: 'driver_release',
  render: () => [{ key: 'ussd.driver.release.ask' }, { key: 'ussd.common.confirm' }, { key: 'ussd.common.cancel' }],
  handleInput: async (input, ctx) => {
    if (input === '2') return { next: 'driver_active' };
    if (input !== '1' || !ctx.driver) return invalid();
    const jobId = ctx.data.drvActiveJobId as string | null;
    if (!jobId) return invalid();
    try {
      const job = await releaseJob(jobId, ctx.driver.id);
      return { end: [{ key: 'ussd.driver.release.done', params: { code: job.jobCode } }] };
    } catch (err) {
      if (err instanceof DomainError && err.code === 'INVALID_STATE') return { end: [{ key: 'ussd.driver.release.tooLate' }] };
      throw err;
    }
  },
};

export const driverPayments: UssdScreen = {
  key: 'driver_payments',
  render: async (ctx) => {
    if (!ctx.driver) return [{ key: 'ussd.pay.none' }, { key: 'ussd.common.back' }];
    const paid = (await listJobsForDriver(ctx.driver.id))
      .filter((j) => j.state === 'PAID')
      .slice(0, 3);
    if (paid.length === 0) return [{ key: 'ussd.pay.none' }, { key: 'ussd.common.back' }];
    return [
      { key: 'ussd.pay.title' },
      ...listLines(
        paid.map((j) => t(ctx.locale, 'ussd.driver.pay.item', { code: j.jobCode, amount: formatGhs(j.quoteAmount) })),
        { hasMore: false },
      ),
    ];
  },
  handleInput: () => ({ next: 'driver_home' }),
};
