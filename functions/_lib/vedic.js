/* Kundli Planet - VedAstro client + classical rules used by
   functions/api/astro/[[path]].js.

   Raw ephemeris values (planet/lagna longitudes, retrograde/combust flags,
   tithi/yoga/karana, Kuja score, Kala Sarpa, Vimshottari periods) come from
   the VedAstro API (https://vedastro.org/API.html). Everything VedAstro has
   no method for (Ashtakoot guna milan, Manglik rules, Pitra dosha, Sade Sati,
   gemstone/rudraksha, numerology tables, daily tara) is derived here from
   those values with fixed, documented classical rules - never randomised.

   Output objects keep the field names kundli-engine.js already reads (the
   old Astroyogi shapes), so the pages did not have to change. */

import { NUMEROLOGY, GEMS, RUDRAKSHA } from "./reference-tables.js";

const VEDASTRO_BASE = "https://vedastro.zaishi.net/api/Calculate/";

export const SIGNS = ["Aries", "Taurus", "Gemini", "Cancer", "Leo", "Virgo", "Libra", "Scorpio", "Sagittarius", "Capricorn", "Aquarius", "Pisces"];
const SIGN_LORD = ["Mars", "Venus", "Mercury", "Moon", "Sun", "Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Saturn", "Jupiter"];
// Spelled as in the previous provider's reports ("Shatbhisha", "Uttra Phalguni",
// "Hast", "Purva Bhadrapad", "Dhanishtha"); the PDF's Hindi dictionary knows all of these.
export const NAKSHATRAS = ["Ashwini", "Bharani", "Krittika", "Rohini", "Mrigshira", "Ardra", "Punarvasu", "Pushya", "Ashlesha",
  "Magha", "Purva Phalguni", "Uttra Phalguni", "Hast", "Chitra", "Swati", "Vishakha", "Anuradha", "Jyeshtha",
  "Mool", "Purva Shadha", "Uttra Shadha", "Shravan", "Dhanishtha", "Shatbhisha", "Purva Bhadrapad", "Uttra Bhadrapad", "Revati"];
const NAK_LORD_CYCLE = ["Ketu", "Venus", "Sun", "Moon", "Mars", "Rahu", "Jupiter", "Saturn", "Mercury"];
const PLANETS = ["Sun", "Moon", "Mars", "Mercury", "Jupiter", "Venus", "Saturn", "Rahu", "Ketu"];
const NAK_SPAN = 360 / 27;

// ---------------------------------------------------------------- VedAstro

// "+05:30" / "-03:30" / "+05:45" from a decimal-hour offset.
export function fmtOffset(tz) {
  const sign = tz < 0 ? "-" : "+";
  const abs = Math.abs(tz);
  let h = Math.floor(abs), m = Math.round((abs - h) * 60);
  if (m === 60) { h += 1; m = 0; }
  return sign + String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
}

const p2 = n => String(n).padStart(2, "0");

export function vaTime(p) {
  return {
    StdTime: `${p2(p.hour)}:${p2(p.min)} ${p2(p.day)}/${p2(p.month)}/${p.year} ${fmtOffset(p.tzone)}`,
    Location: { Name: p.city || "Birth place", Latitude: p.lat, Longitude: p.lon }
  };
}

export function vaNow(p) {
  const d = new Date();
  return {
    StdTime: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} ${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} +00:00`,
    Location: { Name: p.city || "Birth place", Latitude: p.lat, Longitude: p.lon }
  };
}

// VedAstro reports failures (incl. rate limits) as HTTP 200 + Status "Fail",
// so Status is checked, not just the HTTP code.
export async function va(env, method, body) {
  const headers = { "content-type": "application/json" };
  if (env && env.VEDASTRO_API_KEY) headers["x-api-key"] = env.VEDASTRO_API_KEY;
  const r = await fetch(VEDASTRO_BASE + method, {
    method: "POST", headers, body: JSON.stringify({ Ayanamsa: "LAHIRI", ...body })
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.Status !== "Pass" || !j.Payload) {
    const why = j && typeof j.Payload === "string" ? j.Payload.split("\n")[0] : "HTTP " + r.status;
    throw new Error("VedAstro " + method + " failed: " + why);
  }
  return j.Payload[method];
}

// ------------------------------------------------------------ chart basics

const signIdx = lon => Math.floor((((lon % 360) + 360) % 360) / 30);
const nakIdx = lon => Math.min(26, Math.floor((((lon % 360) + 360) % 360) / NAK_SPAN));
const padaOf = lon => Math.min(4, Math.floor(((((lon % 360) + 360) % 360) % NAK_SPAN) / (NAK_SPAN / 4)) + 1);
const houseFrom = (fromSign, sign) => ((sign - fromSign + 12) % 12) + 1;

// Baladi avastha: 6-degree bands, reversed in even (Taurus, Cancer...) signs.
const AWASTHA = ["Bala", "Kumara", "Yuva", "Vriddha", "Mrita"];
function awastha(sIdx, deg) {
  const i = Math.min(4, Math.floor(deg / 6));
  return sIdx % 2 === 0 ? AWASTHA[i] : AWASTHA[4 - i];
}

function row(name, lon, ascSign, retro, combust) {
  const s = signIdx(lon), n = nakIdx(lon), deg = lon - Math.floor(lon / 30) * 30;
  return {
    name, fullDegree: lon, normDegree: deg,
    sign: SIGNS[s], signLord: SIGN_LORD[s],
    nakshatra: NAKSHATRAS[n], nakshatraLord: NAK_LORD_CYCLE[n % 9], nakshatra_pad: padaOf(lon),
    house: houseFrom(ascSign, s),
    planet_awastha: name === "Ascendant" ? "—" : awastha(s, deg), // not defined for the lagna
    isRetro: retro ? "true" : "false", is_planet_set: combust ? "true" : "false"
  };
}

// allTime = VedAstro AllTimeData, allPlanets = AllPlanetData for "All".
// Returns { asc, rows (Ascendant first), by: {Sun: row, ...} }.
export function buildChart(allTime, allPlanets) {
  const ascLon = parseFloat(allTime.GetAscendantLongitude && allTime.GetAscendantLongitude.TotalDegrees);
  if (!isFinite(ascLon)) throw new Error("No ascendant longitude in VedAstro response");
  const asc = signIdx(ascLon);
  const rows = [row("Ascendant", ascLon, asc, false, false)];
  const by = {};
  (allPlanets || []).forEach(entry => {
    const name = Object.keys(entry)[0];
    const v = entry[name];
    if (!PLANETS.includes(name) || !v) return;
    const lon = parseFloat(v.PlanetNirayanaLongitude && v.PlanetNirayanaLongitude.TotalDegrees);
    if (!isFinite(lon)) return;
    // Rahu/Ketu (mean nodes) always move backwards.
    const retro = name === "Rahu" || name === "Ketu" || String(v.IsPlanetRetrograde) === "True";
    const r = row(name, lon, asc, retro, String(v.IsPlanetCombust) === "True");
    by[name] = r;
  });
  PLANETS.forEach(n => { if (by[n]) rows.push(by[n]); });
  if (!by.Moon) throw new Error("No Moon longitude in VedAstro response");
  return { asc, ascLon, rows, by };
}

// GetHoraChart-style 12 houses (house 1 = lagna sign).
const ABBR = { Sun: "Su", Moon: "Mo", Mars: "Ma", Mercury: "Me", Jupiter: "Ju", Venus: "Ve", Saturn: "Sa", Rahu: "Ra", Ketu: "Ke" };
export function lagnaChart(chart) {
  const out = [];
  for (let h = 1; h <= 12; h++) {
    const s = (chart.asc + h - 1) % 12;
    out.push({
      sign_name: SIGNS[s],
      planet_small: PLANETS.filter(n => chart.by[n] && signIdx(chart.by[n].fullDegree) === s).map(n => ABBR[n])
    });
  }
  return out;
}

// ---------------------------------------------- Moon-based attributes

// Attribute names use the previous provider's spellings ("Shoodra", "Maanav",
// "Vyaaghra", "Ant", ...): the English output then matches the old reports and
// the Hindi PDF dictionary (pdf/kp-pdf-i18n.js, kp-pdf-hindi.js) knows them all.
const VARNA = ["Kshatriya", "Vaishya", "Shoodra", "Brahmin"]; // by sign % 4
const VARNA_RANK = { Brahmin: 4, Kshatriya: 3, Vaishya: 2, Shoodra: 1 };
const ELEMENT = ["Fire", "Earth", "Air", "Water"];          // by sign % 4
const GANA_CODE = "DMRMDMDDRRMMDRDRDRRMMDRRMMD";
const GANA_NAME = { D: "Deva", M: "Manushya", R: "Rakshasa" };
const NADI = ["Adi", "Madhya", "Ant", "Ant", "Madhya", "Adi"]; // by nak % 6
const RAJJU = ["Pada", "Kati", "Nabhi", "Kantha", "Sira", "Kantha", "Nabhi", "Kati", "Pada"]; // by nak % 9
// Horse, Elephant, Sheep, Serpent, Dog, Cat, Rat, Cow, Buffalo, Tiger, Deer, Monkey, Mongoose, Lion
const ANIMALS = ["Ashwa", "Gaj", "Mesh", "Sarp", "Shwan", "Marjar", "Mushak", "Gau", "Mahish", "Vyaaghra", "Mrig", "Vanar", "Nakul", "Singh"];
// [animal index, gender] per nakshatra.
const NAK_YONI = [[0, "M"], [1, "M"], [2, "F"], [3, "M"], [3, "F"], [4, "F"], [5, "F"], [2, "M"], [5, "M"],
  [6, "M"], [6, "F"], [7, "M"], [8, "F"], [9, "F"], [8, "M"], [9, "M"], [10, "F"], [10, "M"],
  [4, "M"], [11, "M"], [12, "M"], [11, "F"], [13, "F"], [0, "F"], [13, "M"], [7, "F"], [1, "F"]];
export const YONI_POINTS = [
  [4, 2, 2, 3, 2, 2, 2, 1, 0, 1, 3, 3, 2, 1],
  [2, 4, 3, 3, 2, 2, 2, 2, 3, 1, 2, 3, 2, 0],
  [2, 3, 4, 2, 1, 2, 1, 3, 3, 1, 2, 0, 3, 1],
  [3, 3, 2, 4, 2, 1, 1, 1, 1, 2, 2, 2, 0, 2],
  [2, 2, 1, 2, 4, 2, 1, 2, 2, 1, 0, 2, 1, 1],
  [2, 2, 2, 1, 2, 4, 0, 2, 2, 1, 3, 3, 2, 1],
  [2, 2, 1, 1, 1, 0, 4, 2, 2, 2, 2, 2, 1, 2],
  [1, 2, 3, 1, 2, 2, 2, 4, 3, 0, 3, 2, 2, 1],
  [0, 3, 3, 1, 2, 2, 2, 3, 4, 1, 2, 2, 2, 1],
  [1, 1, 1, 2, 1, 1, 2, 0, 1, 4, 1, 1, 2, 1],
  [3, 2, 2, 2, 0, 3, 2, 3, 2, 1, 4, 2, 2, 1],
  [3, 3, 0, 2, 2, 3, 2, 2, 2, 1, 2, 4, 3, 2],
  [2, 2, 3, 0, 1, 2, 1, 2, 2, 2, 2, 3, 4, 2],
  [1, 0, 1, 2, 1, 1, 2, 1, 1, 1, 1, 2, 2, 4]
];

function vashyaOf(sIdx, deg) {
  if (sIdx === 8) return deg < 15 ? "Maanav" : "Chatushpad";   // Sagittarius
  if (sIdx === 9) return deg < 15 ? "Chatushpad" : "Jalchar";  // Capricorn
  return ["Chatushpad", "Chatushpad", "Maanav", "Jalchar", "Vanchar", "Maanav", "Maanav", "Keet", "", "", "Maanav", "Jalchar"][sIdx];
}
const VASHYA_ORDER = ["Chatushpad", "Maanav", "Jalchar", "Vanchar", "Keet"];
const VASHYA_POINTS = [
  [2, 1, 1, 0.5, 1],
  [1, 2, 0.5, 0, 1],
  [1, 0.5, 2, 1, 1],
  [0.5, 0, 1, 2, 0],
  [1, 1, 1, 0, 2]
];

// Naisargika (natural) friendships, viewed from the first planet.
const FRIENDS = {
  Sun: [["Moon", "Mars", "Jupiter"], ["Venus", "Saturn"]],
  Moon: [["Sun", "Mercury"], []],
  Mars: [["Sun", "Moon", "Jupiter"], ["Mercury"]],
  Mercury: [["Sun", "Venus"], ["Moon"]],
  Jupiter: [["Sun", "Moon", "Mars"], ["Mercury", "Venus"]],
  Venus: [["Mercury", "Saturn"], ["Sun", "Moon"]],
  Saturn: [["Mercury", "Venus"], ["Sun", "Moon", "Mars"]]
};
const rel = (a, b) => FRIENDS[a][0].includes(b) ? "F" : FRIENDS[a][1].includes(b) ? "E" : "N";
const MAITRI_POINTS = { FF: 5, FN: 4, NF: 4, NN: 3, FE: 1, EF: 1, NE: 0.5, EN: 0.5, EE: 0 };
const GANA_POINTS = { DD: 6, DM: 6, DR: 1, MD: 5, MM: 6, MR: 0, RD: 1, RM: 0, RR: 6 }; // boy+girl

function moonInfo(chart) {
  const m = chart.by.Moon;
  const s = signIdx(m.fullDegree), n = nakIdx(m.fullDegree);
  return {
    s, n, deg: m.normDegree,
    varna: VARNA[s % 4], vashya: vashyaOf(s, m.normDegree),
    gana: GANA_CODE[n], nadi: NADI[n % 6], rajju: RAJJU[n % 9],
    yoni: NAK_YONI[n], lord: SIGN_LORD[s]
  };
}

// Name syllable per nakshatra pada (27 x 4).
// Long vowels spelled out ("Saa", "Tee", as in the previous provider's reports)
// so the PDF's syllable transliteration gives the right Devanagari (सा, ती).
const NAME_SYLLABLES = [
  "Choo Che Cho Laa", "Lee Loo Le Lo", "A Ee U E", "O Vaa Vee Voo", "Ve Vo Kaa Kee", "Koo Gha Ng Chha", "Ke Ko Haa Hee",
  "Hoo He Ho Daa", "Dee Doo De Do", "Maa Mee Moo Me", "Mo Taa Tee Too", "Te To Paa Pee", "Poo Sha Naa Thaa", "Pe Po Raa Ree",
  "Roo Re Ro Taa", "Tee Too Te To", "Naa Nee Noo Ne", "No Yaa Yee Yoo", "Ye Yo Bhaa Bhee", "Bhoo Dhaa Phaa Dhaa", "Bhe Bho Jaa Jee",
  "Khee Khoo Khe Kho", "Gaa Gee Goo Ge", "Go Saa See Soo", "Se So Da Dee", "Doo Tha Jha Na", "De Do Chaa Chee"
].map(s => s.split(" "));
// Yunja: Revati-Mrigashira = Purva, Ardra-Jyeshtha = Madhya, Mula-U.Bhadrapada = Para.
const yunjaOf = n => (n === 26 || n <= 4) ? "Purva" : n <= 17 ? "Madhya" : "Parbhaag";

// Tithi / yoga / karana names from VedAstro's numbers (its own name strings use
// spellings such as "Sukla", "Soola", "Visti" that the PDF dictionary lacks).
const TITHI = ["Pratipada", "Dwitiya", "Tritiya", "Chaturthi", "Panchami", "Shashthi", "Saptami", "Ashtami",
  "Navami", "Dashami", "Ekadashi", "Dwadashi", "Trayodashi", "Chaturdashi"];
function tithiName(num) {
  const t = parseInt(num, 10);
  if (!(t >= 1 && t <= 30)) return null;
  if (t === 15) return "Purnima";
  if (t === 30) return "Amavasya";
  return (t < 15 ? "Shukla " : "Krishna ") + TITHI[(t - 1) % 15];
}
const YOGAS = ["Vishkambha", "Priti", "Ayushman", "Saubhagya", "Shobhana", "Atiganda", "Sukarma", "Dhriti", "Shool",
  "Ganda", "Vriddhi", "Dhruva", "Vyaghata", "Harshana", "Vajra", "Siddhi", "Vyatipata", "Variyan", "Parigha",
  "Shiva", "Siddha", "Sadhya", "Shubha", "Shukla", "Brahma", "Indra", "Vaidhriti"];
const yogaName = num => YOGAS[parseInt(num, 10) - 1] || null;
// KaranaNumber = half-tithi 1..60: 1 Kimstughna, 2-57 the 7 movable karanas in
// turn, 58 Shakuni, 59 Chatushpad, 60 Naga.
const MOVABLE_KARANAS = ["Bava", "Balava", "Kaulava", "Taitil", "Gara", "Vanija", "Vishti"];
function karanaName(num) {
  const k = parseInt(num, 10);
  if (!(k >= 1 && k <= 60)) return null;
  if (k === 1) return "Kimstughna";
  if (k === 58) return "Shakuni";
  if (k === 59) return "Chatushpad";
  if (k === 60) return "Naga";
  return MOVABLE_KARANAS[(k - 2) % 7];
}
// Paya by the Moon's nakshatra (the method of the previous provider's reports:
// Vishakha -> Silver, Shatabhisha / Purva Bhadrapada -> Copper):
// Revati-Mrigashira = Gold, Ardra-Anuradha = Silver, Jyeshtha-U.Bhadrapada = Copper.
const payaOf = n => (n === 26 || n <= 4) ? "Gold" : n <= 16 ? "Silver" : "Copper";

// GetAstroDetail-shaped basic details.
export function astroDetails(chart, allTime) {
  const mi = moonInfo(chart), moon = chart.by.Moon;
  return {
    ascendant: SIGNS[chart.asc], ascendant_lord: SIGN_LORD[chart.asc],
    sign: SIGNS[mi.s], SignLord: mi.lord,
    Naksahtra: moon.nakshatra, NaksahtraLord: moon.nakshatraLord, Charan: moon.nakshatra_pad,
    Yog: yogaName(allTime.NithyaYogaNumber),
    Karan: karanaName(allTime.KaranaNumber),
    Tithi: tithiName(allTime.TithiNumber),
    tatva: ELEMENT[mi.s % 4], Varna: mi.varna, Gan: GANA_NAME[mi.gana], Nadi: mi.nadi,
    Vashya: mi.vashya, Yoni: ANIMALS[mi.yoni[0]],
    yunja: yunjaOf(mi.n), paya: payaOf(mi.n),
    name_alphabet: NAME_SYLLABLES[mi.n][moon.nakshatra_pad - 1]
  };
}

// ------------------------------------------------------------ Hindi names
// Text fields carry a "<field>_hi" Hindi sibling. The pages show it when the
// UI is in Hindi; the English field stays the source for the PDF (which runs
// its own Hindi dictionary over it).

const SIGNS_HI = ["मेष", "वृषभ", "मिथुन", "कर्क", "सिंह", "कन्या", "तुला", "वृश्चिक", "धनु", "मकर", "कुंभ", "मीन"];
const PLANET_HI = { Sun: "सूर्य", Moon: "चंद्र", Mars: "मंगल", Mercury: "बुध", Jupiter: "गुरु", Venus: "शुक्र", Saturn: "शनि", Rahu: "राहु", Ketu: "केतु" };
const NAK_HI = ["अश्विनी", "भरणी", "कृत्तिका", "रोहिणी", "मृगशिरा", "आर्द्रा", "पुनर्वसु", "पुष्य", "आश्लेषा", "मघा", "पूर्वा फाल्गुनी", "उत्तरा फाल्गुनी", "हस्त",
  "चित्रा", "स्वाती", "विशाखा", "अनुराधा", "ज्येष्ठा", "मूल", "पूर्वाषाढ़ा", "उत्तराषाढ़ा", "श्रवण", "धनिष्ठा", "शतभिषा", "पूर्वा भाद्रपद", "उत्तरा भाद्रपद", "रेवती"];
const ordHi = n => ({ 1: "पहले", 2: "दूसरे", 3: "तीसरे", 4: "चौथे", 6: "छठे" })[n] || n + "वें";
// Feminine form, for राशि.
const ordHiF = n => ({ 1: "पहली", 2: "दूसरी", 3: "तीसरी", 4: "चौथी", 6: "छठी" })[n] || n + "वीं";

// ---------------------------------------------------------- Ashtakoot

const TARA_NAMES = ["Janma", "Sampat", "Vipat", "Kshema", "Pratyari", "Sadhaka", "Naidhana", "Mitra", "Parama Mitra"];
const TARA_HI = ["जन्म", "संपत", "विपत", "क्षेम", "प्रत्यरि", "साधक", "नैधन", "मित्र", "परम मित्र"];
const taraIdx = (from, to) => ((to - from + 27) % 27) % 9; // 0 = Janma ... 8 = Parama Mitra
const taraGood = t => t !== 2 && t !== 4 && t !== 6;          // Vipat, Pratyari, Naidhana are bad

// Our own observation lines per koot: [English, Hindi], each [none, partial, full].
const KOOT_OBSERVATIONS = {
  varna: [[
    "Your outlooks on work and duty differ; respecting each other's ways will help.",
    "Your approaches to work and duty are partly in tune.",
    "Your outlooks on work and duty are in harmony, so you support each other's goals."
  ], [
    "कार्य और कर्तव्य के प्रति आपके दृष्टिकोण भिन्न हैं; एक-दूसरे के तरीकों का सम्मान सहायक होगा।",
    "कार्य और कर्तव्य के प्रति आपके दृष्टिकोण आंशिक रूप से मेल खाते हैं।",
    "कार्य और कर्तव्य के प्रति आपके दृष्टिकोण में सामंजस्य है, इसलिए आप एक-दूसरे के लक्ष्यों में सहयोगी रहेंगे।"
  ]],
  vashya: [[
    "Natural attraction is low; mutual effort will be needed to stay close.",
    "There is a fair natural attraction between you that can grow with time.",
    "There is a strong natural pull between you and a wish to care for each other."
  ], [
    "स्वाभाविक आकर्षण कम है; निकटता बनाए रखने के लिए दोनों के प्रयास आवश्यक होंगे।",
    "आपके बीच ठीक-ठाक स्वाभाविक आकर्षण है जो समय के साथ बढ़ सकता है।",
    "आपके बीच गहरा स्वाभाविक आकर्षण है और एक-दूसरे की देखभाल की भावना है।"
  ]],
  tara: [[
    "The birth stars are not favourable for each other; health and comfort need attention.",
    "The birth stars are favourable from one side; comfort and well-being are moderate.",
    "The birth stars support each other, favouring comfort, health and prosperity."
  ], [
    "जन्म नक्षत्र एक-दूसरे के लिए अनुकूल नहीं हैं; स्वास्थ्य और सुख पर ध्यान देना होगा।",
    "जन्म नक्षत्र एक ओर से अनुकूल हैं; सुख और कल्याण मध्यम रहेगा।",
    "जन्म नक्षत्र एक-दूसरे के सहायक हैं, जिससे सुख, स्वास्थ्य और समृद्धि को बल मिलता है।"
  ]],
  yoni: [[
    "Physical compatibility is weak; patience and understanding will be important.",
    "Physical compatibility is moderate and can deepen with emotional closeness.",
    "Physical and intimate compatibility is excellent."
  ], [
    "शारीरिक अनुकूलता कमज़ोर है; धैर्य और समझ महत्वपूर्ण रहेंगे।",
    "शारीरिक अनुकूलता मध्यम है और भावनात्मक निकटता से गहरी हो सकती है।",
    "शारीरिक और अंतरंग अनुकूलता उत्तम है।"
  ]],
  maitri: [[
    "The Moon sign lords are not friendly; differences of opinion may need care.",
    "The Moon sign lords are reasonably compatible, giving a workable friendship.",
    "The Moon sign lords are friends, giving natural understanding and affection."
  ], [
    "चंद्र राशि स्वामी आपस में मित्र नहीं हैं; मतभेदों को सावधानी से संभालना होगा।",
    "चंद्र राशि स्वामी पर्याप्त अनुकूल हैं, जिससे व्यावहारिक मित्रता बनती है।",
    "चंद्र राशि स्वामी आपस में मित्र हैं, जिससे स्वाभाविक समझ और स्नेह रहता है।"
  ]],
  gan: [[
    "Your temperaments differ widely; patience will help avoid friction.",
    "Your temperaments are partly compatible, with some adjustment needed.",
    "Your temperaments match well, so daily life together feels easy."
  ], [
    "आपके स्वभाव में बड़ा अंतर है; धैर्य से टकराव टाला जा सकता है।",
    "आपके स्वभाव आंशिक रूप से अनुकूल हैं, कुछ समायोजन की आवश्यकता होगी।",
    "आपके स्वभाव अच्छी तरह मेल खाते हैं, इसलिए साथ का दैनिक जीवन सहज रहेगा।"
  ]],
  bhakut: [[
    "The Moon signs form an unfavourable pair (Bhakoot dosha); family and financial matters need care.",
    "The Moon signs are moderately compatible for family and finances.",
    "The Moon signs are well placed for family welfare, love and prosperity."
  ], [
    "चंद्र राशियां प्रतिकूल युग्म बनाती हैं (भकूट दोष); पारिवारिक और आर्थिक मामलों में सावधानी रखें।",
    "चंद्र राशियां परिवार और धन के लिए मध्यम रूप से अनुकूल हैं।",
    "चंद्र राशियां पारिवारिक सुख, प्रेम और समृद्धि के लिए अनुकूल हैं।"
  ]],
  nadi: [[
    "Both share the same Nadi (Nadi dosha), traditionally a concern for health and progeny.",
    "Nadi compatibility is partial.",
    "Different Nadis, which is traditionally favourable for health and progeny."
  ], [
    "दोनों की नाड़ी एक ही है (नाड़ी दोष), जिसे परंपरागत रूप से स्वास्थ्य और संतान के लिए चिंता का विषय माना जाता है।",
    "नाड़ी अनुकूलता आंशिक है।",
    "दोनों की नाड़ी भिन्न है, जो परंपरागत रूप से स्वास्थ्य और संतान के लिए शुभ है।"
  ]]
};

export function ashtakoot(boyChart, girlChart) {
  const b = moonInfo(boyChart), g = moonInfo(girlChart);
  const koot = (male, female, total, received, description, description_hi) => ({
    male_koot_attribute: male, female_koot_attribute: female, total_points: total, received_points: received, description, description_hi
  });
  const bhakutCount = houseFrom(g.s, b.s);
  const out = {
    varna: koot(b.varna, g.varna, 1, VARNA_RANK[b.varna] >= VARNA_RANK[g.varna] ? 1 : 0, "Natural Refinement / Work", "स्वभाव / कार्य"),
    vashya: koot(b.vashya, g.vashya, 2, VASHYA_POINTS[VASHYA_ORDER.indexOf(b.vashya)][VASHYA_ORDER.indexOf(g.vashya)], "Innate Giving / Attraction towards each other", "पारस्परिक आकर्षण और नियंत्रण"),
    tara: koot(NAKSHATRAS[b.n], NAKSHATRAS[g.n], 3, (taraGood(taraIdx(g.n, b.n)) ? 1.5 : 0) + (taraGood(taraIdx(b.n, g.n)) ? 1.5 : 0), "Comfort - Prosperity - Health", "सुख, समृद्धि और स्वास्थ्य"),
    yoni: koot(ANIMALS[b.yoni[0]], ANIMALS[g.yoni[0]], 4, YONI_POINTS[b.yoni[0]][g.yoni[0]], "Intimate Physical", "अंतरंगता और शारीरिक अनुकूलता"),
    maitri: koot(b.lord, g.lord, 5, b.lord === g.lord ? 5 : MAITRI_POINTS[rel(b.lord, g.lord) + rel(g.lord, b.lord)], "Friendship", "मित्रता और स्नेह"),
    gan: koot(GANA_NAME[b.gana], GANA_NAME[g.gana], 6, GANA_POINTS[b.gana + g.gana], "Temperament", "स्वभाव"),
    bhakut: koot(SIGNS[b.s], SIGNS[g.s], 7, [2, 12, 5, 9, 6, 8].includes(bhakutCount) ? 0 : 7, "Constructive Ability / Constructivism / Society and Couple", "प्रेम, परिवार और धन"),
    nadi: koot(b.nadi, g.nadi, 8, b.nadi === g.nadi ? 0 : 8, "Progeny / Excess", "स्वास्थ्य और संतान")
  };
  // One observation per koot, by score level: none / partial / full.
  Object.keys(out).forEach(k => {
    const r = out[k];
    const level = r.received_points >= r.total_points ? 2 : r.received_points > 0 ? 1 : 0;
    r.Extra_Description = KOOT_OBSERVATIONS[k][0][level];
    r.Extra_Description_hi = KOOT_OBSERVATIONS[k][1][level];
  });
  const received = Object.values(out).reduce((s, k) => s + k.received_points, 0);
  const pass = received >= 18;
  out.total = { total_points: 36, received_points: received, minimum_required: 18 };
  out.conclusion = {
    match: pass,
    report: pass ? `${received} of 36 gunas match, above the minimum of 18.` : `Only ${received} of 36 gunas match, below the minimum of 18.`,
    report_hi: pass ? `36 में से ${received} गुण मिलते हैं, जो न्यूनतम 18 से अधिक है।` : `36 में से केवल ${received} गुण मिलते हैं, जो न्यूनतम 18 से कम है।`
  };
  return out;
}

const VEDHA_PAIRS = [[0, 17], [1, 16], [2, 15], [3, 14], [5, 21], [6, 20], [7, 19], [8, 18], [9, 26], [10, 25], [11, 24], [12, 23], [4, 13], [13, 22], [4, 22]];
export function rajjuDosha(boyChart, girlChart) { return moonInfo(boyChart).rajju === moonInfo(girlChart).rajju; }
export function vedhaDosha(boyChart, girlChart) {
  const a = moonInfo(boyChart).n, b = moonInfo(girlChart).n;
  return VEDHA_PAIRS.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
}

// ------------------------------------------------------------- Manglik

const MANGLIK_HOUSES = [1, 2, 4, 7, 8, 12];
const ord = n => n + (n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th");

// Manglik rule lists as the previous provider (AstrologyAPI) reports them -
// reproduced exactly on 40/40 test charts: Sun, Mars, Saturn, Rahu and Ketu
// placed in, or aspecting, houses 1/2/4/7/8/12 counted from the Lagna (whole-sign
// houses; aspects: all 7th, Mars 4/8, Saturn 3/10, Rahu/Ketu 5/9). Each rule has
// one fixed sentence, which depends on the planet (placement) or house (aspect).
const RULE_PLANETS = ["Sun", "Mars", "Saturn", "Rahu", "Ketu"];
const RULE_ASPECTS = { Sun: [7], Mars: [4, 7, 8], Saturn: [3, 7, 10], Rahu: [5, 7, 9], Ketu: [5, 7, 9] };
const HOUSE_WORD = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth", "Eleventh", "Twelfth"];
const HOUSE_HI = ["प्रथम", "द्वितीय", "तृतीय", "चतुर्थ", "पंचम", "षष्ठ", "सप्तम", "अष्टम", "नवम", "दशम", "एकादश", "द्वादश"];
function placementRule(p, h) {
  const H = HOUSE_WORD[h - 1], hHi = HOUSE_HI[h - 1] + " भाव", pHi = PLANET_HI[p];
  if (p === "Mars") return [`${H} house is occupied by planet Mars in your birth chart.`, `आपकी जन्म कुंडली में ${hHi} में ${pHi} ग्रह स्थित है।`];
  if (p === "Saturn") return [`Planet Saturn is in ${H} house in your horoscope.`, `आपकी कुंडली में ${pHi} ग्रह ${hHi} में है।`];
  return [`Planet ${p} is situated in ${H} house in your birth chart.`, `आपकी जन्म कुंडली में ${pHi} ग्रह ${hHi} में स्थित है।`];
}
function aspectRule(p, h) {
  const H = HOUSE_WORD[h - 1], hHi = HOUSE_HI[h - 1] + " भाव", pHi = PLANET_HI[p];
  if (h === 1) return [`Your first house in birth chart is aspected by planet ${p}.`, `आपकी जन्म कुंडली के ${hHi} पर ${pHi} ग्रह की दृष्टि है।`];
  if (h === 2 || h === 8) return [`${p} is aspecting ${H.toLowerCase()} house of your birth chart.`, `${pHi} की दृष्टि आपकी जन्म कुंडली के ${hHi} पर है।`];
  return [`${H} house of your birth chart is aspected by ${p}${h === 12 ? "." : ""}`, `आपकी जन्म कुंडली के ${hHi} पर ${pHi} की दृष्टि है।`];
}
export function manglikRuleLists(chart) {
  const placed = [], aspected = [];
  for (const p of RULE_PLANETS) {
    if (!chart.by[p]) continue;
    const h = houseFrom(chart.asc, signIdx(chart.by[p].fullDegree));
    if (MANGLIK_HOUSES.includes(h)) placed.push([h, p]);
    for (const a of RULE_ASPECTS[p]) {
      const ah = ((h + a - 2) % 12) + 1;
      if (MANGLIK_HOUSES.includes(ah)) aspected.push([ah, p]);
    }
  }
  const byHouse = (x, y) => x[0] - y[0] || RULE_PLANETS.indexOf(x[1]) - RULE_PLANETS.indexOf(y[1]);
  const house = placed.sort(byHouse).map(([h, p]) => placementRule(p, h));
  const aspect = aspected.sort(byHouse).map(([h, p]) => aspectRule(p, h));
  return {
    based_on_house: house.map(r => r[0]), based_on_house_hi: house.map(r => r[1]),
    based_on_aspect: aspect.map(r => r[0]), based_on_aspect_hi: aspect.map(r => r[1])
  };
}

// kujaScore = VedAstro KujaDosaScore. It is a raw strength score (values above
// 100 occur), not a percentage, so it is passed through as kuja_dosa_score only.
export function manglik(chart, kujaScore) {
  const mars = chart.by.Mars;
  if (!mars) return null;
  const marsSign = signIdx(mars.fullDegree);
  const fromLagna = houseFrom(chart.asc, marsSign);
  const fromMoon = houseFrom(signIdx(chart.by.Moon.fullDegree), marsSign);
  const house = [], houseHi = [];
  if (MANGLIK_HOUSES.includes(fromLagna)) { house.push(`Mars is in the ${ord(fromLagna)} house from the Lagna`); houseHi.push(`मंगल लग्न से ${ordHi(fromLagna)} भाव में है`); }
  if (MANGLIK_HOUSES.includes(fromMoon)) { house.push(`Mars is in the ${ord(fromMoon)} house from the Moon`); houseHi.push(`मंगल चंद्र से ${ordHi(fromMoon)} भाव में है`); }
  const cancel = [], cancelHi = [];
  if (marsSign === 0 || marsSign === 7) { cancel.push(`Mars is in its own sign (${SIGNS[marsSign]})`); cancelHi.push(`मंगल अपनी राशि (${SIGNS_HI[marsSign]}) में है`); }
  if (marsSign === 9) { cancel.push("Mars is exalted in Capricorn"); cancelHi.push("मंगल मकर राशि में उच्च का है"); }
  const present = house.length > 0;
  const cancelled = present && cancel.length > 0;
  const isPresent = present && !cancelled;
  const score = parseFloat(kujaScore);
  return {
    // The detailed rule lists follow the previous provider exactly; the
    // present / not-present verdict above stays on the classical Mars rule.
    manglik_present_rule: manglikRuleLists(chart),
    manglik_cancel_rule: cancel, manglik_cancel_rule_hi: cancelHi,
    is_mars_manglik_cancelled: cancelled,
    manglik_status: isPresent ? "Present" : cancelled ? "Cancelled" : "Not present",
    manglik_status_hi: isPresent ? "उपस्थित" : cancelled ? "निरस्त" : "अनुपस्थित",
    percentage_manglik_present: null,
    percentage_manglik_after_cancellation: null,
    kuja_dosa_score: isFinite(score) ? score : null,
    is_present: isPresent,
    manglik_report: isPresent
      ? `Manglik Dosha is present: ${house.join("; ")}.`
      : cancelled
        ? `Mars occupies a Manglik house (${house.join("; ")}), but the dosha is cancelled because ${cancel.join("; ")}.`
        : `Manglik Dosha is not present: Mars is in the ${ord(fromLagna)} house from the Lagna and the ${ord(fromMoon)} from the Moon.`,
    manglik_report_hi: isPresent
      ? `मांगलिक दोष उपस्थित है: ${houseHi.join("; ")}।`
      : cancelled
        ? `मंगल मांगलिक भाव में है (${houseHi.join("; ")}), परंतु दोष निरस्त है क्योंकि ${cancelHi.join("; ")}।`
        : `मांगलिक दोष नहीं है: मंगल लग्न से ${ordHi(fromLagna)} और चंद्र से ${ordHi(fromMoon)} भाव में है।`
  };
}

export function manglikConclusion(m1, m2) {
  if (!m1 || !m2) return null;
  const match = m1.is_present === m2.is_present;
  return {
    match,
    report: match
      ? (m1.is_present ? "Both are Manglik, so the dosha is considered balanced." : "Neither is Manglik.")
      : "Only one partner is Manglik, which is traditionally considered a mismatch.",
    report_hi: match
      ? (m1.is_present ? "दोनों मांगलिक हैं, इसलिए दोष संतुलित माना जाता है।" : "दोनों में से कोई भी मांगलिक नहीं है।")
      : "केवल एक साथी मांगलिक है, जिसे पारंपरिक रूप से असंगत माना जाता है।"
  };
}

// ----------------------------------------------------------- Kala Sarpa

export function kalsarpa(ks) {
  if (!ks || typeof ks.IsOccuring !== "boolean") return null;
  const escaped = ks.EscapedPlanets || [];
  const one = escaped.length === 1;
  return {
    present: ks.IsOccuring,
    one_line: ks.IsOccuring
      ? "All seven planets lie on one side of the Rahu-Ketu axis, so Kaal Sarp Dosha is present."
      : `Kaal Sarp Dosha is not present: ${escaped.join(", ") || "some planets"} ${one ? "lies" : "lie"} outside the Rahu-Ketu axis.`,
    one_line_hi: ks.IsOccuring
      ? "सभी सात ग्रह राहु-केतु अक्ष के एक ही ओर हैं, इसलिए कालसर्प दोष उपस्थित है।"
      : `कालसर्प दोष नहीं है: ${escaped.map(p => PLANET_HI[p] || p).join(", ") || "कुछ ग्रह"} राहु-केतु अक्ष से बाहर ${one ? "है" : "हैं"}।`
  };
}

// ----------------------------------------------------------- Pitra dosha

const sameSign = (a, b) => a && b && signIdx(a.fullDegree) === signIdx(b.fullDegree);
const PITRA_REMEDIES = [
  "Offer water (tarpan) to your ancestors on Amavasya and during Pitru Paksha.",
  "Perform Shraddha or Narayan Bali puja for the ancestors.",
  "Feed Brahmins, cows, crows and the needy, especially on Amavasya.",
  "Water a Peepal tree and light a lamp under it on Saturdays.",
  "Chant the Pitru Gayatri or recite the Pitru Stotra regularly."
];
const PITRA_REMEDIES_HI = [
  "अमावस्या और पितृ पक्ष में पितरों को जल (तर्पण) अर्पित करें।",
  "पितरों के लिए श्राद्ध या नारायण बलि पूजा करवाएं।",
  "विशेषकर अमावस्या पर ब्राह्मणों, गायों, कौओं और ज़रूरतमंदों को भोजन कराएं।",
  "शनिवार को पीपल के पेड़ में जल चढ़ाएं और उसके नीचे दीपक जलाएं।",
  "नियमित रूप से पितृ गायत्री मंत्र या पितृ स्तोत्र का पाठ करें।"
];

export function pitraDosh(chart) {
  const by = chart.by;
  const ninthLord = by[SIGN_LORD[(chart.asc + 8) % 12]];
  const rules = [], rulesHi = [];
  const add = (cond, en, hi) => { if (cond) { rules.push(en); rulesHi.push(hi); } };
  add(sameSign(by.Sun, by.Rahu), "the Sun is conjunct Rahu", "सूर्य की राहु से युति है");
  add(sameSign(by.Sun, by.Ketu), "the Sun is conjunct Ketu", "सूर्य की केतु से युति है");
  add(sameSign(by.Sun, by.Saturn), "the Sun is conjunct Saturn", "सूर्य की शनि से युति है");
  add(sameSign(by.Moon, by.Rahu), "the Moon is conjunct Rahu", "चंद्र की राहु से युति है");
  add(sameSign(by.Rahu, by.Saturn), "Rahu is conjunct Saturn", "राहु की शनि से युति है");
  add(by.Rahu && by.Rahu.house === 9, "Rahu is in the 9th house", "राहु नवम भाव में है");
  add(by.Ketu && by.Ketu.house === 9, "Ketu is in the 9th house", "केतु नवम भाव में है");
  add(ninthLord && (sameSign(ninthLord, by.Rahu) || sameSign(ninthLord, by.Ketu)),
    `the 9th lord ${ninthLord && ninthLord.name} is conjunct Rahu or Ketu`, `नवमेश ${ninthLord && PLANET_HI[ninthLord.name]} की राहु या केतु से युति है`);
  const present = rules.length > 0;
  return {
    is_pitri_dosha_present: present,
    rules_matched: rules,
    conclusion: present
      ? `Pitra Dosha is present because ${rules.join(", ")}.`
      : "Pitra Dosha is not present: the Sun, Moon and 9th house are free from Rahu, Ketu and Saturn.",
    conclusion_hi: present
      ? `पितृ दोष उपस्थित है क्योंकि ${rulesHi.join(", ")}।`
      : "पितृ दोष नहीं है: सूर्य, चंद्र और नवम भाव राहु, केतु और शनि के प्रभाव से मुक्त हैं।",
    remedies: PITRA_REMEDIES, remedies_hi: PITRA_REMEDIES_HI
  };
}

// -------------------------------------------------------------- Sade Sati

// saturnNowLon = Saturn's current sidereal longitude.
export function sadeSati(chart, saturnNowLon) {
  const moonSign = signIdx(chart.by.Moon.fullDegree), satSign = signIdx(saturnNowLon);
  const pos = houseFrom(moonSign, satSign);
  const phase = { 12: "rising (first)", 1: "peak (second)", 2: "setting (third)" }[pos];
  const phaseHi = { 12: "आरंभिक (पहला)", 1: "चरम (दूसरा)", 2: "अंतिम (तीसरा)" }[pos];
  return {
    sadhesati_status: !!phase,
    moon_sign: SIGNS[moonSign], saturn_sign: SIGNS[satSign],
    is_undergoing_sadhesati: phase
      ? `Sade Sati is active: Saturn is transiting ${SIGNS[satSign]}, the ${phase} phase for a ${SIGNS[moonSign]} Moon.`
      : `Sade Sati is not active: Saturn is transiting ${SIGNS[satSign]}, the ${ord(pos)} sign from your ${SIGNS[moonSign]} Moon.`,
    is_undergoing_sadhesati_hi: phase
      ? `साढ़े साती सक्रिय है: शनि ${SIGNS_HI[satSign]} राशि में गोचर कर रहा है, जो ${SIGNS_HI[moonSign]} चंद्र राशि के लिए ${phaseHi} चरण है।`
      : `साढ़े साती सक्रिय नहीं है: शनि ${SIGNS_HI[satSign]} राशि में गोचर कर रहा है, जो आपकी ${SIGNS_HI[moonSign]} चंद्र राशि से ${ordHiF(pos)} राशि है।`
  };
}

export const SADE_SATI_REMEDIES = {
  remedies: [
    "Recite the Hanuman Chalisa on Tuesdays and Saturdays.",
    "Chant the Shani mantra \"Om Sham Shanaishcharaya Namah\" 108 times on Saturdays.",
    "Donate black sesame, mustard oil, black cloth or iron on Saturdays.",
    "Light a mustard-oil lamp under a Peepal tree on Saturday evenings.",
    "Serve the elderly, labourers and the needy."
  ],
  remedies_hi: [
    "मंगलवार और शनिवार को हनुमान चालीसा का पाठ करें।",
    "शनिवार को शनि मंत्र \"ॐ शं शनैश्चराय नमः\" का 108 बार जाप करें।",
    "शनिवार को काले तिल, सरसों का तेल, काला वस्त्र या लोहा दान करें।",
    "शनिवार की शाम पीपल के पेड़ के नीचे सरसों के तेल का दीपक जलाएं।",
    "बुज़ुर्गों, श्रमिकों और ज़रूरतमंदों की सेवा करें।"
  ]
};

// --------------------------------------------------- Gemstone / Rudraksha

// Life stone = Lagna lord, Benefic = 5th lord, Lucky = 9th lord; each gem's
// details come from the previous provider's table (reference-tables.js).
export function gemstones(chart) {
  const lord = h => SIGN_LORD[(chart.asc + h - 1) % 12];
  return { LIFE: { ...GEMS[lord(1)] }, BENEFIC: { ...GEMS[lord(5)] }, LUCKY: { ...GEMS[lord(9)] } };
}

// The previous provider picks the rudraksha by the Moon sign alone.
export function rudraksha(chart) {
  return { ...RUDRAKSHA[SIGNS[signIdx(chart.by.Moon.fullDegree)]] };
}

// ------------------------------------------------------------- Dasha

// Standard (Janma) Vimshottari, computed from the Moon's longitude. VedAstro's
// DasaForLife auto-picks a variant (e.g. Lagna Vimshottari) per chart, which
// does not match the usual Moon-based periods, so it is not used.
const DASA_ORDER = ["Ketu", "Venus", "Sun", "Moon", "Mars", "Rahu", "Jupiter", "Saturn", "Mercury"];
const DASA_YEARS = { Ketu: 7, Venus: 20, Sun: 6, Moon: 10, Mars: 7, Rahu: 18, Jupiter: 16, Saturn: 19, Mercury: 17 };
const DASA_YEAR_MS = 365.25 * 86400000;

// UTC ms -> "D-M-YYYY H:M" in the chart's timezone (the form
// kundli-engine.js parseApiDashaDate reads).
function dashaDate(ms, tzone) {
  const d = new Date(ms + tzone * 3600000);
  return `${d.getUTCDate()}-${d.getUTCMonth() + 1}-${d.getUTCFullYear()} ${d.getUTCHours()}:${d.getUTCMinutes()}`;
}

// moonLon = natal Moon sidereal longitude; birthMs = birth instant (UTC ms).
export function dashas(moonLon, birthMs, tzone, now = Date.now()) {
  const n = nakIdx(moonLon);
  const done = (((moonLon % 360) + 360) % 360 - n * NAK_SPAN) / NAK_SPAN; // fraction of the nakshatra already passed
  const first = n % 9;
  let start = birthMs - done * DASA_YEARS[DASA_ORDER[first]] * DASA_YEAR_MS;
  const majors = [];
  for (let k = 0; k < 9; k++) {
    const lord = DASA_ORDER[(first + k) % 9];
    const end = start + DASA_YEARS[lord] * DASA_YEAR_MS;
    majors.push({ lord, start, end });
    start = end;
  }
  const row = x => ({ planet: x.lord, start: dashaDate(x.start, tzone), end: dashaDate(x.end, tzone) });
  const major = majors.find(m => m.start <= now && now < m.end) || null;
  let minor = null;
  if (major) {
    let s = major.start;
    const i0 = DASA_ORDER.indexOf(major.lord);
    for (let j = 0; j < 9; j++) {
      const lord = DASA_ORDER[(i0 + j) % 9];
      const e = s + DASA_YEARS[major.lord] * DASA_YEARS[lord] / 120 * DASA_YEAR_MS;
      if (s <= now && now < e) { minor = { lord, start: s, end: e }; break; }
      s = e;
    }
  }
  return {
    majorDasha: { Details: majors.map(row) },
    currentDasha: { major: major ? row(major) : null, minor: minor ? row(minor) : null }
  };
}


// ---------------------------------------------------------- Numerology

const reduce = n => { while (n > 9) n = String(n).split("").reduce((s, d) => s + +d, 0); return n; };
// Chaldean letter values: the live previous-provider API gives "Varun" -> 2.
const CHALDEAN = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 8, g: 3, h: 5, i: 1, j: 1, k: 2, l: 3, m: 4, n: 5, o: 7, p: 8, q: 1, r: 2, s: 3, t: 4, u: 6, v: 6, w: 6, x: 5, y: 1, z: 7 };

// Radical / destiny / name numbers, plus the previous provider's table row
// for the radical number (reference-tables.js).
export function numerology(p) {
  const radical = reduce(p.day);
  const letters = String(p.name || "").toLowerCase().replace(/[^a-z]/g, "");
  return {
    radical_number: radical,
    destiny_number: reduce(String(p.day) + String(p.month) + String(p.year)),
    name_number: letters ? reduce(letters.split("").reduce((s, c) => s + CHALDEAN[c], 0)) : null,
    ...NUMEROLOGY[radical]
  };
}

// --------------------------------------------- Daily nakshatra (tara bala)

const TARA_QUALITY = [1, 2, 0, 2, 0, 2, 0, 2, 2]; // 0 bad, 1 mixed, 2 good
// [bad, mixed, good] per category, English then Hindi.
const PREDICTION_TEXT = {
  health: [[
    "Energy may run low today; rest well, eat light and avoid overexertion.",
    "Health stays steady, though a simple routine and enough sleep will help.",
    "Vitality is strong today; a good day to start a healthy habit."
  ], [
    "आज ऊर्जा कम रह सकती है; अच्छा आराम करें, हल्का भोजन लें और अधिक परिश्रम से बचें।",
    "स्वास्थ्य स्थिर रहेगा, फिर भी सरल दिनचर्या और पर्याप्त नींद मददगार होगी।",
    "आज स्फूर्ति भरपूर है; कोई स्वस्थ आदत शुरू करने के लिए अच्छा दिन है।"
  ]],
  emotions: [[
    "Moods may swing; avoid reacting in haste and give yourself quiet time.",
    "Feelings are mixed but manageable; talk things through with someone you trust.",
    "You feel calm and positive, which helps you connect warmly with others."
  ], [
    "मन में उतार-चढ़ाव संभव है; जल्दबाज़ी में प्रतिक्रिया न दें और स्वयं को शांत समय दें।",
    "भावनाएं मिली-जुली पर संभली हुई रहेंगी; किसी भरोसेमंद व्यक्ति से बात करें।",
    "आप शांत और सकारात्मक महसूस करेंगे, जिससे दूसरों से आत्मीय जुड़ाव होगा।"
  ]],
  profession: [[
    "Work may meet delays or friction; double-check details and postpone major decisions.",
    "Routine work goes smoothly; keep to your plans rather than taking big risks.",
    "A productive day at work; efforts are noticed and new tasks go well."
  ], [
    "कार्य में देरी या टकराव संभव है; विवरण दोबारा जांचें और बड़े निर्णय टालें।",
    "नियमित कार्य सुचारु रहेंगे; बड़े जोखिम लेने के बजाय अपनी योजना पर टिके रहें।",
    "कार्यक्षेत्र में उत्पादक दिन; आपके प्रयासों पर ध्यान जाएगा और नए कार्य अच्छे से होंगे।"
  ]],
  luck: [[
    "Luck is not on your side today; avoid speculation and new financial commitments.",
    "Luck is average; steady effort brings better results than chance.",
    "Fortune favours you today; a good time to begin important work."
  ], [
    "आज भाग्य साथ नहीं है; सट्टे और नई वित्तीय प्रतिबद्धताओं से बचें।",
    "भाग्य सामान्य है; संयोग की बजाय निरंतर प्रयास बेहतर परिणाम देगा।",
    "आज भाग्य आपके साथ है; महत्वपूर्ण कार्य शुरू करने का अच्छा समय है।"
  ]],
  personal_life: [[
    "Misunderstandings are possible at home; patience and kind words will help.",
    "Family life is stable; small gestures of care will strengthen bonds.",
    "Relationships feel warm and supportive; enjoy time with loved ones."
  ], [
    "घर में गलतफहमी संभव है; धैर्य और मधुर वाणी सहायक होगी।",
    "पारिवारिक जीवन स्थिर रहेगा; छोटे-छोटे स्नेह भरे प्रयास रिश्तों को मज़बूत करेंगे।",
    "रिश्तों में गर्मजोशी और सहयोग रहेगा; प्रियजनों के साथ समय का आनंद लें।"
  ]],
  travel: [[
    "Avoid unnecessary travel today; if you must go, plan carefully.",
    "Short trips are fine, though delays are possible.",
    "Travel is favourable and likely to be pleasant and useful."
  ], [
    "आज अनावश्यक यात्रा से बचें; यदि जाना ज़रूरी हो तो सावधानी से योजना बनाएं।",
    "छोटी यात्राएं ठीक हैं, हालांकि देरी संभव है।",
    "यात्रा अनुकूल है और सुखद व उपयोगी रहने की संभावना है।"
  ]]
};

export function nakshatraPrediction(chart, moonNowLon) {
  const birthNak = nakIdx(chart.by.Moon.fullDegree), todayNak = nakIdx(moonNowLon);
  const t = taraIdx(birthNak, todayNak), q = TARA_QUALITY[t];
  const prediction = {}, prediction_hi = {};
  Object.keys(PREDICTION_TEXT).forEach(k => { prediction[k] = PREDICTION_TEXT[k][0][q]; prediction_hi[k] = PREDICTION_TEXT[k][1][q]; });
  prediction.health = `The Moon transits ${NAKSHATRAS[todayNak]} today, the ${TARA_NAMES[t]} tara from your birth star ${NAKSHATRAS[birthNak]}. ` + prediction.health;
  prediction_hi.health = `आज चंद्रमा ${NAK_HI[todayNak]} नक्षत्र में है, जो आपके जन्म नक्षत्र ${NAK_HI[birthNak]} से ${TARA_HI[t]} तारा है। ` + prediction_hi.health;
  return { birth_moon_nakshatra: NAKSHATRAS[birthNak], today_nakshatra: NAKSHATRAS[todayNak], tara: TARA_NAMES[t], prediction, prediction_hi };
}

// "Sun - 188.44, Moon - 181.99, ..." (VedAstro AllPlanetLongitude) -> {Sun: 188.44, ...}
export function parseLongitudes(str) {
  const out = {};
  String(str || "").split(",").forEach(part => {
    const m = /^\s*([A-Za-z]+)\s*-\s*([\d.]+)/.exec(part);
    if (m) out[m[1]] = parseFloat(m[2]);
  });
  return out;
}
