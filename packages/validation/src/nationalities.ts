// ISO 3166-1 alpha-2 codes from Debian iso-codes. Display names come from Intl.
const COUNTRY_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT',
  'AU', 'AW', 'AX', 'AZ', 'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI',
  'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT', 'BV', 'BW', 'BY',
  'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
  'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM',
  'DO', 'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK',
  'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL',
  'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
  'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR',
  'IS', 'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN',
  'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS',
  'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW',
  'MX', 'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP',
  'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM',
  'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM',
  'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF',
  'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW',
  'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
  'VN', 'VU', 'WF', 'WS', 'XK', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
];

const LOCAL_LABELS: Readonly<Record<string, string>> = {
  AE: 'Emirati', BD: 'Bangladeshi', EG: 'Egyptian', ET: 'Ethiopian', IN: 'Indian',
  JO: 'Jordanian', KE: 'Kenyan', LB: 'Lebanese', LK: 'Sri Lankan', MA: 'Moroccan',
  NG: 'Nigerian', NP: 'Nepalese', PH: 'Filipino', PK: 'Pakistani', SA: 'Saudi',
  SD: 'Sudanese', SY: 'Syrian', TN: 'Tunisian', YE: 'Yemeni',
};

const EXTRA_ALIASES: Readonly<Record<string, readonly string[]>> = {
  AE: ['UAE'], AU: ['Australian'], BH: ['Bahraini'], BR: ['Brazilian'], CA: ['Canadian'],
  CN: ['Chinese'], DE: ['German'], DZ: ['Algerian'], ES: ['Spanish'], FR: ['French'],
  GB: ['UK', 'British'], IQ: ['Iraqi'], IT: ['Italian'], JP: ['Japanese'], KR: ['Korean', 'South Korean'],
  KW: ['Kuwaiti'], LY: ['Libyan'], NP: ['Nepali'], OM: ['Omani'], PS: ['Palestine', 'Palestinian'],
  QA: ['Qatari'], SA: ['Saudi Arabian', 'KSA'], SO: ['Somali'], TR: ['Turkish', 'Türkiye'],
  US: ['USA', 'American'], XK: ['Kosovan'],
};

export const nationalityTextKey = (value: string) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');

const names = new Intl.DisplayNames('en', { type: 'region' });
export const WORLD_NATIONALITIES = COUNTRY_CODES.map((code) => {
  const country = names.of(code) ?? code;
  const value = LOCAL_LABELS[code] ?? country;
  return { code, country, value, aliases: [code, country, value, ...(EXTRA_ALIASES[code] ?? [])] };
});

const byNationality = new Map(WORLD_NATIONALITIES.flatMap((option) =>
  option.aliases.map((alias) => [nationalityTextKey(alias), option] as const),
));

export const findWorldNationality = (value: string) => byNationality.get(nationalityTextKey(value));
export const nationalityIdentity = (value: string) => findWorldNationality(value)?.code ?? nationalityTextKey(value);
