import regions from './chile-regions.json';

// ISO 3166-1 alpha-2. Intl supplies the Spanish names used in the form.
const countryCodes = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ
VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/);

const display = new Intl.DisplayNames('es', { type: 'region' });
const collator = new Intl.Collator('es');
export const billingCountries = countryCodes.map((code) => ({ code, name: display.of(code)! }))
  .sort((a, b) => collator.compare(a.name, b.name));

// Comunas del catálogo de Códigos Únicos Territoriales de SUBDERE.
export const billingRegions = regions.map(({ name, communes }) => ({ name, communes: communes.sort(collator.compare) }))
  .sort((a, b) => collator.compare(a.name, b.name));

function normalized(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}

export function billingCountry(value: string) {
  const key = normalized(value);
  return billingCountries.find(({ code, name }) => code.toLowerCase() === key || normalized(name) === key);
}

export function searchBillingCountries(value: string) {
  const query = normalized(value);
  if (!query) return billingCountries;
  return billingCountries.filter(({ code, name }) => code.toLowerCase() === query || normalized(name).includes(query));
}

export function chileBillingLocation(region: string, ...localities: string[]) {
  const key = normalized(region).replace(/^region (?:de |del )?/, '');
  const selected = billingRegions.find(({ name }) => normalized(name) === key || normalized(name).startsWith(`${key} `));
  for (const locality of localities) {
    const cityKey = normalized(locality).replace(/^comuna de /, '');
    const match = (selected ? [selected] : billingRegions).find(({ communes }) => communes.some((name) => normalized(name) === cityKey));
    if (match) return { region: match.name, city: match.communes.find((name) => normalized(name) === cityKey)! };
  }
  return { region: selected?.name ?? '', city: '' };
}
