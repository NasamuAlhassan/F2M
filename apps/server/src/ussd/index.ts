import { registerScreens } from './machine';
import {
  driverActive,
  driverRelease,
  driverHome,
  driverOfferDetail,
  driverOffers,
  driverPayments,
  driverRegConfirm,
  driverRegName,
  driverRegPin,
  driverRegRegion,
  driverRegVehicle,
} from './screens/driver';
import { deleteConfirm, helpScreen, reportWhat, reportWhich } from './screens/help';
import { groupDetail, groupLeaveConfirm, groupsList } from './screens/groups';
import { home } from './screens/home';
import { intentCommodity, intentQty, intentWhen } from './screens/intent';
import { langSettings, langWelcome } from './screens/language';
import { lotDetail, lotEditPrice, lotEditQty, lotEditReady, lotSoldConfirm, lotsList, lotWithdrawConfirm } from './screens/lots';
import { offerCounterConfirm, offerCounterPrice, offerCounterUnits, offerDetail, offersList } from './screens/offers';
import { requestConfirm, requestDetail, requestPickLot, requestPrice, requestsList, requestUnits } from './screens/requests';
import { paymentsScreen } from './screens/payments';
import { pricesCommodity, pricesShow } from './screens/prices';
import { reportConfirm, reportCommodity, reportMarket, reportMarketName, reportPrice, reportUnit } from './screens/report';
import { regConfirm, regDistrict, regName, regRegion, welcome } from './screens/register';
import { sellBand, sellCommodity, sellConfirm, sellPrice, sellQty, sellReady, sellUnit } from './screens/sell';

registerScreens(
  langWelcome,
  langSettings,
  welcome,
  regName,
  regRegion,
  regDistrict,
  regConfirm,
  home,
  intentCommodity,
  intentWhen,
  intentQty,
  helpScreen,
  reportWhat,
  reportWhich,
  deleteConfirm,
  sellCommodity,
  sellUnit,
  sellQty,
  sellBand,
  sellReady,
  sellPrice,
  sellConfirm,
  lotsList,
  lotDetail,
  lotWithdrawConfirm,
  lotEditPrice,
  lotEditQty,
  lotSoldConfirm,
  lotEditReady,
  groupsList,
  groupDetail,
  groupLeaveConfirm,
  offersList,
  offerDetail,
  offerCounterPrice,
  offerCounterUnits,
  offerCounterConfirm,
  requestsList,
  requestDetail,
  requestPickLot,
  requestUnits,
  requestPrice,
  requestConfirm,
  paymentsScreen,
  pricesCommodity,
  pricesShow,
  reportCommodity,
  reportUnit,
  reportMarket,
  reportMarketName,
  reportPrice,
  reportConfirm,
  driverRegName,
  driverRegRegion,
  driverRegVehicle,
  driverRegPin,
  driverRegConfirm,
  driverHome,
  driverOffers,
  driverOfferDetail,
  driverActive,
  driverRelease,
  driverPayments,
);

export { handleUssdRequest } from './machine';
