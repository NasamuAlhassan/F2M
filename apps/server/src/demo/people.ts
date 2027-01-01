/**
 * The made-up people of the demo world (world.ts). Every name, business and phone number here is
 * invented; the towns and roads are real so the map reads true. No real company is named.
 */

export type Band = 'A' | 'B' | 'C';
export interface Point {
  lat: number;
  lng: number;
}

/** The languages F2M speaks (AVAILABLE_LOCALES): English, Twi, Ewe, Dagbani, Hausa, Kusaal. */
export type FarmerLocale = 'en' | 'tw' | 'ee' | 'dag' | 'ha' | 'kus';

export interface FarmerSeed {
  key: string;
  name: string;
  regionCode: string;
  town: string;
  at: Point;
  crops: string[];
  landmark: string;
  /**
   * The language the farmer chose for texts, calls and menus, as people around that town would:
   * Twi across the Akan regions, Ewe in Volta and Oti, Dagbani in Northern and North East (Mampruli
   * is close kin), Kusaal around Bawku, Hausa in a few northern market towns, and English here and
   * there, mostly where the local language (Gurune, Kasem, Dagaare, Gonja, Dangme) is not one F2M
   * speaks yet. Fixed here, not drawn from the dice, so the world stays the same.
   */
  locale: FarmerLocale;
}

export interface BuyerSeed {
  key: string;
  name: string;
  company: string;
  /** What kind of buyer, for the presenter: never shown as a claim about a real business. */
  kind: 'processor' | 'school' | 'hotel' | 'market trader' | 'exporter';
  regionCode: string;
  town: string;
  at: Point;
  crops: string[];
}

export interface DriverSeed {
  key: string;
  name: string;
  regionCode: string;
  vehicle: 'tricycle' | 'van' | 'light_truck';
  /** A real town on a real trunk road, where the driver is waiting. */
  at: Point;
  road: string;
}

export const FARMERS: FarmerSeed[] = [
  { key: 'ama', name: 'Ama Serwaa Boakye', regionCode: 'ASHANTI', town: 'Ejura', at: { lat: 7.383, lng: -1.356 }, crops: ['MAIZE', 'YAM'], landmark: 'Behind the Presby school', locale: 'tw' },
  { key: 'kwaku', name: 'Kwaku Agyemang Duah', regionCode: 'ASHANTI', town: 'Akomadan', at: { lat: 7.404, lng: -1.951 }, crops: ['TOMATO', 'PEPPER'], landmark: 'Near the irrigation canal', locale: 'tw' },
  { key: 'akosua', name: 'Akosua Nyarko', regionCode: 'ASHANTI', town: 'Agogo', at: { lat: 6.8, lng: -1.082 }, crops: ['PLANTAIN', 'CASSAVA'], landmark: 'Past the hospital junction', locale: 'tw' },
  { key: 'sarpong', name: 'Yaw Sarpong Mensah', regionCode: 'ASHANTI', town: 'Mampong', at: { lat: 7.063, lng: -1.4 }, crops: ['MAIZE', 'SOYBEAN'], landmark: 'Opposite the district assembly', locale: 'en' },
  // The stage farmer (docs/summit/rehearsal.md): English by default, so judges never read an unreviewed
  // machine translation by surprise. The presenter can show the switch live: dial, 7 Language, 2 Twi.
  { key: 'kofi', name: 'Kofi Boateng Asare', regionCode: 'BONO_EAST', town: 'Techiman', at: { lat: 7.59, lng: -1.939 }, crops: ['MAIZE', 'TOMATO'], landmark: 'By the Tuobodom road', locale: 'en' },
  { key: 'yawf', name: 'Yaw Frimpong Manu', regionCode: 'BONO_EAST', town: 'Kintampo', at: { lat: 8.056, lng: -1.731 }, crops: ['YAM', 'MAIZE'], landmark: 'Near the waterfalls road', locale: 'tw' },
  { key: 'abena', name: 'Abena Kyeremaa', regionCode: 'BONO_EAST', town: 'Nkoranza', at: { lat: 7.561, lng: -1.706 }, crops: ['MAIZE', 'CASSAVA'], landmark: 'Behind the Methodist church', locale: 'tw' },
  { key: 'kwabena', name: 'Kwabena Adu Gyamfi', regionCode: 'BONO_EAST', town: 'Atebubu', at: { lat: 7.752, lng: -0.983 }, crops: ['YAM', 'GROUNDNUT'], landmark: 'At the lorry station', locale: 'tw' },
  { key: 'akua', name: 'Akua Donkor Ansah', regionCode: 'BONO', town: 'Wenchi', at: { lat: 7.739, lng: -2.104 }, crops: ['TOMATO', 'YAM'], landmark: 'Next to the borehole', locale: 'tw' },
  { key: 'tawiah', name: 'Kwame Tawiah Owusu', regionCode: 'BONO', town: 'Berekum', at: { lat: 7.454, lng: -2.586 }, crops: ['PLANTAIN', 'MAIZE'], landmark: 'Behind the Catholic church', locale: 'tw' },
  { key: 'pokuaa', name: 'Adwoa Pokuaa', regionCode: 'BONO', town: 'Dormaa Ahenkro', at: { lat: 7.283, lng: -2.867 }, crops: ['CASSAVA', 'PLANTAIN'], landmark: 'Near the chief’s palace', locale: 'tw' },
  { key: 'adiza', name: 'Adiza Mahama Iddrisu', regionCode: 'NORTHERN', town: 'Tamale', at: { lat: 9.401, lng: -0.839 }, crops: ['RICE', 'SOYBEAN'], landmark: 'Off the Bolgatanga road', locale: 'dag' },
  { key: 'abdulai', name: 'Abdulai Sulemana', regionCode: 'NORTHERN', town: 'Savelugu', at: { lat: 9.624, lng: -0.825 }, crops: ['RICE', 'MAIZE'], landmark: 'Beside the mosque', locale: 'dag' },
  { key: 'fatimatu', name: 'Fatimatu Alhassan', regionCode: 'NORTHERN', town: 'Yendi', at: { lat: 9.443, lng: -0.009 }, crops: ['YAM', 'SOYBEAN'], landmark: 'Near the Gbewaa palace road', locale: 'dag' },
  { key: 'iddrisu', name: 'Iddrisu Yakubu Tia', regionCode: 'NORTHERN', town: 'Tolon', at: { lat: 9.43, lng: -1.063 }, crops: ['RICE', 'GROUNDNUT'], landmark: 'By the rice fields', locale: 'dag' },
  { key: 'memunatu', name: 'Memunatu Abukari', regionCode: 'NORTHERN', town: 'Karaga', at: { lat: 9.924, lng: -0.432 }, crops: ['SOYBEAN', 'COWPEA'], landmark: 'Behind the clinic', locale: 'dag' },
  { key: 'atinga', name: 'Atinga Ayamga', regionCode: 'UPPER_EAST', town: 'Bolgatanga', at: { lat: 10.786, lng: -0.851 }, crops: ['TOMATO', 'MILLET'], landmark: 'Near the Vea dam', locale: 'ha' },
  { key: 'ayamba', name: 'Ayamba Abugri', regionCode: 'UPPER_EAST', town: 'Bawku', at: { lat: 11.06, lng: -0.242 }, crops: ['ONION', 'GROUNDNUT'], landmark: 'Off the market road', locale: 'kus' },
  { key: 'adongo', name: 'Adongo Akolgo', regionCode: 'UPPER_EAST', town: 'Navrongo', at: { lat: 10.895, lng: -1.092 }, crops: ['RICE', 'MILLET'], landmark: 'Near the Tono canal', locale: 'en' },
  { key: 'azure', name: 'Azure Apuri', regionCode: 'UPPER_EAST', town: 'Zebilla', at: { lat: 10.933, lng: -0.47 }, crops: ['COWPEA', 'SORGHUM'], landmark: 'Past the police station', locale: 'kus' },
  { key: 'dery', name: 'Dery Kuuyeledong', regionCode: 'UPPER_WEST', town: 'Wa', at: { lat: 10.06, lng: -2.501 }, crops: ['GROUNDNUT', 'SORGHUM'], landmark: 'Near the Wa Naa palace road', locale: 'ha' },
  { key: 'bayor', name: 'Naa Bayor Dakura', regionCode: 'UPPER_WEST', town: 'Nadowli', at: { lat: 10.374, lng: -2.667 }, crops: ['MILLET', 'COWPEA'], landmark: 'By the district office', locale: 'en' },
  { key: 'nabie', name: 'Gifty Nabie', regionCode: 'UPPER_WEST', town: 'Jirapa', at: { lat: 10.537, lng: -2.7 }, crops: ['SORGHUM', 'GROUNDNUT'], landmark: 'Behind the market', locale: 'en' },
  { key: 'wumbei', name: 'Salifu Wumbei', regionCode: 'NORTH_EAST', town: 'Walewale', at: { lat: 10.35, lng: -0.8 }, crops: ['SOYBEAN', 'SORGHUM'], landmark: 'Near the White Volta bridge road', locale: 'dag' },
  { key: 'zenabu', name: 'Zenabu Seidu', regionCode: 'NORTH_EAST', town: 'Nalerigu', at: { lat: 10.527, lng: -0.368 }, crops: ['COWPEA', 'GROUNDNUT'], landmark: 'Near the Baptist hospital', locale: 'dag' },
  { key: 'jakpa', name: 'Jakpa Mumuni', regionCode: 'SAVANNAH', town: 'Damongo', at: { lat: 9.083, lng: -1.818 }, crops: ['SOYBEAN', 'YAM'], landmark: 'On the Mole road', locale: 'en' },
  { key: 'safia', name: 'Safia Bukari', regionCode: 'SAVANNAH', town: 'Salaga', at: { lat: 8.551, lng: -0.519 }, crops: ['YAM', 'CASSAVA'], landmark: 'Near the Salaga market', locale: 'ha' },
  { key: 'alidu', name: 'Alidu Kipo', regionCode: 'SAVANNAH', town: 'Buipe', at: { lat: 8.783, lng: -1.467 }, crops: ['MAIZE', 'YAM'], landmark: 'By the fuel depot road', locale: 'en' },
  { key: 'kafui', name: 'Kafui Dzramedo', regionCode: 'VOLTA', town: 'Ho', at: { lat: 6.601, lng: 0.471 }, crops: ['PEPPER', 'CASSAVA'], landmark: 'Near the Ho central market', locale: 'ee' },
  { key: 'selorm', name: 'Selorm Agbeko', regionCode: 'VOLTA', town: 'Kpando', at: { lat: 6.995, lng: 0.292 }, crops: ['CASSAVA', 'MAIZE'], landmark: 'Down the Torkor road', locale: 'ee' },
  { key: 'edem', name: 'Edem Kpodo', regionCode: 'VOLTA', town: 'Anloga', at: { lat: 5.794, lng: 0.897 }, crops: ['ONION', 'PEPPER'], landmark: 'By the lagoon beds', locale: 'ee' },
  { key: 'esi', name: 'Esi Ahiable', regionCode: 'VOLTA', town: 'Hohoe', at: { lat: 7.152, lng: 0.473 }, crops: ['RICE', 'PLANTAIN'], landmark: 'Near the Wli road', locale: 'ee' },
  { key: 'nana', name: 'Nana Akua Ofori', regionCode: 'EASTERN', town: 'Nkawkaw', at: { lat: 6.551, lng: -0.766 }, crops: ['PLANTAIN', 'CASSAVA'], landmark: 'Off the Kwahu road', locale: 'tw' },
  { key: 'ampofo', name: 'Kwesi Ampofo', regionCode: 'EASTERN', town: 'Asamankese', at: { lat: 5.86, lng: -0.663 }, crops: ['CASSAVA', 'PEPPER'], landmark: 'Behind the lorry park', locale: 'tw' },
  { key: 'ocansey', name: 'Tetteh Ocansey', regionCode: 'EASTERN', town: 'Akuse', at: { lat: 6.1, lng: 0.124 }, crops: ['RICE', 'PEPPER'], landmark: 'Near the irrigation office', locale: 'en' },
  { key: 'quansah', name: 'Efua Quansah', regionCode: 'CENTRAL', town: 'Twifo Praso', at: { lat: 5.609, lng: -1.549 }, crops: ['PLANTAIN', 'CASSAVA'], landmark: 'Near the Pra bridge', locale: 'tw' },
  { key: 'ekow', name: 'Ekow Arthur', regionCode: 'CENTRAL', town: 'Assin Fosu', at: { lat: 5.7, lng: -1.275 }, crops: ['CASSAVA', 'MAIZE'], landmark: 'Off the Cape Coast road', locale: 'tw' },
  { key: 'korkor', name: 'Korkor Adjei', regionCode: 'GREATER_ACCRA', town: 'Ada', at: { lat: 5.783, lng: 0.633 }, crops: ['TOMATO', 'PEPPER'], landmark: 'Near the Sege junction', locale: 'en' },
  { key: 'nsor', name: 'Nsor Bawa', regionCode: 'OTI', town: 'Nkwanta', at: { lat: 8.265, lng: 0.519 }, crops: ['YAM', 'MAIZE'], landmark: 'By the market square', locale: 'ee' },
  { key: 'birago', name: 'Afia Birago Amponsah', regionCode: 'AHAFO', town: 'Goaso', at: { lat: 6.803, lng: -2.517 }, crops: ['PLANTAIN', 'MAIZE'], landmark: 'Near the forestry office', locale: 'tw' },
];

export const BUYERS: BuyerSeed[] = [
  { key: 'feedmill', name: 'Yaw Opoku Agyei', company: 'Golden Hen Feeds', kind: 'processor', regionCode: 'ASHANTI', town: 'Kumasi', at: { lat: 6.66, lng: -1.6 }, crops: ['MAIZE', 'SOYBEAN', 'SORGHUM'] },
  { key: 'ricemill', name: 'Rahinatu Iddi', company: 'Savanna Sun Rice Mill', kind: 'processor', regionCode: 'NORTHERN', town: 'Tamale', at: { lat: 9.42, lng: -0.86 }, crops: ['RICE', 'MILLET'] },
  { key: 'school', name: 'Mercy Ansah', company: 'Bright Future School Kitchen', kind: 'school', regionCode: 'CENTRAL', town: 'Kasoa', at: { lat: 5.534, lng: -0.417 }, crops: ['RICE', 'COWPEA', 'MAIZE', 'YAM', 'CASSAVA'] },
  { key: 'hotel', name: 'Dennis Tetteh', company: 'Sankofa Ridge Hotel', kind: 'hotel', regionCode: 'GREATER_ACCRA', town: 'Accra', at: { lat: 5.605, lng: -0.171 }, crops: ['TOMATO', 'PEPPER', 'ONION', 'PLANTAIN', 'YAM'] },
  { key: 'queen', name: 'Akosua Boatemaa', company: 'Boatemaa Trading, Makola', kind: 'market trader', regionCode: 'GREATER_ACCRA', town: 'Makola, Accra', at: { lat: 5.548, lng: -0.207 }, crops: ['TOMATO', 'PEPPER', 'ONION', 'PLANTAIN', 'CASSAVA'] },
  { key: 'exporter', name: 'Nii Armah Quaye', company: 'Tano Valley Exports', kind: 'exporter', regionCode: 'GREATER_ACCRA', town: 'Tema', at: { lat: 5.669, lng: -0.017 }, crops: ['GROUNDNUT', 'PEPPER', 'SOYBEAN', 'COWPEA'] },
];

export const DRIVERS: DriverSeed[] = [
  { key: 'issah', name: 'Issah Fuseini', regionCode: 'SAVANNAH', vehicle: 'light_truck', at: { lat: 8.783, lng: -1.467 }, road: 'Kumasi–Tamale road at Buipe' },
  { key: 'kwame', name: 'Kwame Asante Mensah', regionCode: 'ASHANTI', vehicle: 'van', at: { lat: 6.72, lng: -1.47 }, road: 'Accra–Kumasi road at Ejisu' },
  { key: 'mensah', name: 'Mensah Tetteh', regionCode: 'BONO_EAST', vehicle: 'light_truck', at: { lat: 7.59, lng: -1.939 }, road: 'Kumasi–Tamale road at Techiman' },
  { key: 'kwesi', name: 'Kwesi Arhin', regionCode: 'GREATER_ACCRA', vehicle: 'tricycle', at: { lat: 5.775, lng: 0.07 }, road: 'Accra–Aflao road at Dawhenya' },
  { key: 'yakubu', name: 'Yakubu Sanda', regionCode: 'UPPER_EAST', vehicle: 'tricycle', at: { lat: 10.786, lng: -0.851 }, road: 'Tamale–Bolgatanga road at Bolgatanga' },
  { key: 'kojo', name: 'Kojo Baffoe', regionCode: 'EASTERN', vehicle: 'van', at: { lat: 6.551, lng: -0.766 }, road: 'Accra–Kumasi road at Nkawkaw' },
  { key: 'dogbe', name: 'Emmanuel Dogbe', regionCode: 'VOLTA', vehicle: 'van', at: { lat: 6.25, lng: 0.13 }, road: 'Accra–Ho road at Juapong' },
  { key: 'abu', name: 'Abu Seidu', regionCode: 'NORTH_EAST', vehicle: 'van', at: { lat: 10.35, lng: -0.8 }, road: 'Tamale–Bolgatanga road at Walewale' },
];

/** The small world: a subset every present-day scene and test can rely on. */
export const SMALL = {
  farmers: ['ama', 'kofi', 'yawf', 'akua', 'adiza', 'atinga', 'ayamba', 'kafui', 'nana', 'korkor'],
  drivers: ['issah', 'kwame', 'mensah', 'kwesi'],
};

export const GROUPS: Array<{ name: string; kind: 'cooperative' | 'farmer_group' | 'association'; rep: string; members: string[]; verified: boolean; small: boolean }> = [
  { name: 'Bawku Onion and Groundnut Growers', kind: 'farmer_group', rep: 'ayamba', members: ['atinga', 'azure', 'zenabu'], verified: true, small: true },
  { name: 'Tolon Rice Farmers Cooperative', kind: 'cooperative', rep: 'iddrisu', members: ['adiza', 'abdulai', 'adongo'], verified: true, small: false },
  { name: 'Kpando Cassava Women’s Association', kind: 'association', rep: 'selorm', members: ['kafui', 'esi'], verified: false, small: false },
];
