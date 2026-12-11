import { describe, expect, it } from 'vitest';
import { registerBuyer } from './buyers';
import { getDriverByPhone, registerDriver } from './drivers';
import { DomainError } from './errors';
import { getFarmerByPhone, registerFarmer, updateFarmerProfile } from './farmers';
import { registerLot } from './lots';
import { listNotificationsForPhone } from './notifications';

describe('farmer profile + listing receipts (M30, D-040)', () => {
  it('registration queues the sms.registered receipt in the chosen locale', async () => {
    const farmer = await registerFarmer({ phone: '+233209990501', name: 'Receipt One', regionCode: 'NORTHERN', locale: 'tw' });
    expect(farmer.locale).toBe('tw');
    const inbox = await listNotificationsForPhone(farmer.phone);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.templateKey).toBe('sms.registered');
    // Gate closed + tw catalog has no sms.registered → honest English text.
    expect(inbox[0]!.message).toContain('Welcome Receipt One!');
    expect(inbox[0]!.message).toContain('*384*7247#');
  });

  it('a USSD lot queues sms.lotListed; a web lot does not (the dashboard is the record)', async () => {
    const farmer = await registerFarmer({ phone: '+233209990502', name: 'Receipt Two', regionCode: 'NORTHERN' });
    await registerLot({ farmerId: farmer.id, commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 4, declaredBand: 'B' });
    let receipts = (await listNotificationsForPhone(farmer.phone)).filter((n) => n.templateKey === 'sms.lotListed');
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.message).toContain('4 50kg bag of Maize');

    await registerLot({
            farmerId: farmer.id,
            commodityCode: 'MAIZE',
            unitCode: 'BAG_50KG',
            unitQty: 2,
            declaredBand: 'B',
            channel: 'web',
          });
    receipts = (await listNotificationsForPhone(farmer.phone)).filter((n) => n.templateKey === 'sms.lotListed');
    expect(receipts).toHaveLength(1); // unchanged — web sellers get no SMS receipt
  });

  it('updateFarmerProfile sets a valid locale and refuses an unknown one', async () => {
    const farmer = await registerFarmer({ phone: '+233209990503', name: 'Locale Three', regionCode: 'NORTHERN' });
    expect((await updateFarmerProfile(farmer.id, { locale: 'dag' })).locale).toBe('dag');
    expect((await updateFarmerProfile(farmer.id, {})).locale).toBe('dag'); // no-op keeps it
    await expect((() => updateFarmerProfile(farmer.id, { locale: 'xx' }))()).rejects.toThrow(DomainError);
    await expect((() => registerFarmer({ phone: '+233209990504', name: 'Bad', regionCode: 'NORTHERN', locale: 'zz' }))()).rejects.toThrow(/Unknown locale/);
  });
});

describe('one phone, one role (D-021)', () => {
  it('a buyer\'s or a driver\'s number cannot also register as a farmer, however it is written', async () => {
    // A buyer who signed up on the web, then dials the short code and picks "Register".
    await registerBuyer({ phone: '0209990511', name: 'Web Buyer', regionCode: 'NORTHERN' });
    await expect(registerFarmer({ phone: '+233209990511', name: 'Same Person', regionCode: 'NORTHERN' })).rejects.toMatchObject({ code: 'ROLE_TAKEN', status: 409 });
    await registerDriver({ phone: '233209990512', name: 'Phone Driver', regionCode: 'NORTHERN', vehicleClassCode: 'van' });
    await expect(registerFarmer({ phone: '0209990512', name: 'Same Driver', regionCode: 'NORTHERN' })).rejects.toMatchObject({ code: 'ROLE_TAKEN', status: 409 });
    expect(await getFarmerByPhone('0209990511')).toBeUndefined();
    expect(await getFarmerByPhone('0209990512')).toBeUndefined();
  });

  it('a buyer\'s number cannot also register as a driver', async () => {
    await registerBuyer({ phone: '+233209990513', name: 'Web Buyer Two', regionCode: 'NORTHERN' });
    await expect(registerDriver({ phone: '0209990513', name: 'Same Buyer', regionCode: 'NORTHERN', vehicleClassCode: 'van' })).rejects.toMatchObject({ code: 'ROLE_TAKEN', status: 409 });
    expect(await getDriverByPhone('0209990513')).toBeUndefined();
  });
});
