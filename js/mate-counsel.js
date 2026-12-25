// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// What the first mate can tell the captain unasked for by any storyteller: the questions that fit where the ship
// and the captain are just now, and the mate's answer to each, put together from what the game and the country's
// model already hold (the reckoning, the wind, the stores, the port, the talk of the town, who stands in sight, the
// mate's own life). Nothing here is invented, and nothing is asked of anyone: it is all read from `about`, which
// the game gathers (js/main.js):
//   mate     {name, model, role, sex, port, about: {born, home, spouse, children, head, nature, learning}}
//   now      the game as it stands (date, realm, where, ship, captain, voyage)
//   near     who is about the captain ashore ({place, inSight, atPosts, lastAskedAfter})
//   news     the realm's annals as they are told ({date, text, cat})
//   town     the model's own record of the port in sight, or null
//   market   what the port's merchants quote today ({name, buy, sell, offered, held, usual}), or null
//   landing  how the captain may get ashore just now ({way, port, keeps}), or null where no port is in reach. `way`
//            is 'pilot', 'moor', 'making-fast', 'alongside', 'boat' or 'under-way'; `keeps` is false in a scene
//            that is not the saved voyage, where a port keeps no account
import { compassPointName, formatLatitude, formatLongitude } from './voyage/compass.js';

const counselList = (names) => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
const counselFirst = (name) => String(name ?? '').trim().split(' ')[0];
const counselArticle = (word) => (/^[aeiou]/i.test(word) ? 'an ' : 'a ') + word;
// A count as a mate would say it: near enough.
export function counselSouls(n) {
  if (!(n > 0)) return 'no one';
  if (n < 100) return String(Math.round(n));
  const step = n < 1000 ? 50 : n < 10000 ? 100 : 1000;
  return 'some ' + (Math.round(n / step) * step).toLocaleString('en-US');
}
const wrap180 = (deg) => ((deg % 360) + 540) % 360 - 180;
// How she lies to the wind, by the angle between where it blows from and where she heads.
export function counselPointOfSail(windFrom, heading) {
  const off = Math.abs(wrap180(windFrom - heading));
  return off < 40 ? 'She is in irons, or near it: she will not lie so close.' : off < 62 ? 'She is close-hauled.' : off < 105 ? 'She has the wind on the beam.'
    : off < 155 ? 'She has it on the quarter: her best point.' : 'She runs before it.';
}

export const ROYAL_TOPIC_RE = /\b(queen|king|monarch|crown|palace|pa[cç]o|ribeira|castle|alc[aá][cç]ova|alc[aá]zar|where.*live|court)\b/i;

function resolveStaleMeta(about) {
  const where = about?.now?.where ?? {};
  if (where.kind === 'port') return null;
  const srcObj = about?.intel ?? about?.now?.realm ?? about?.town ?? about?.market?.[0] ?? about?.news?.[0] ?? null;
  if (!srcObj || srcObj.stale !== true) return null;
  const source = about?.intel?.source ?? about?.now?.realm?.source ?? about?.town?.source ?? { kind: 'port' };
  const portName = about?.intel?.portName ?? about?.town?.name ?? about?.now?.voyage?.from ?? 'Lisboa';
  const ageDays = Math.max(0, Math.floor(Number(about?.intel?.ageDays ?? srcObj.ageDays ?? about?.now?.voyage?.daysOut ?? 0)));
  const spokenDaysAgo = Number.isFinite(about?.intel?.spokenDaysAgo) ? Math.max(0, Math.floor(about.intel.spokenDaysAgo)) : 0;
  const transitDaysAtHail = Number.isFinite(about?.intel?.transitDaysAtHail) ? Math.max(0, Math.round(about.intel.transitDaysAtHail)) : ageDays;
  return { portName, ageDays, source, spokenDaysAgo, transitDaysAtHail };
}

function wrapStaleCounsel(about, bodyText) {
  const meta = resolveStaleMeta(about);
  if (!meta || !bodyText) return bodyText;
  const trimmed = String(bodyText).replace(/\s+$/, '');
  if (meta.source?.kind === 'hail') {
    const vesselKind = meta.source.shipKind || 'caravel';
    const vesselName = meta.source.shipName || 'passing sail';
    const masterBit = meta.source.masterName ? ` (Master ${meta.source.masterName})` : '';
    const spokenBit = `${meta.spokenDaysAgo} ${meta.spokenDaysAgo === 1 ? 'day' : 'days'} past`;
    const outBit = `${meta.transitDaysAtHail} ${meta.transitDaysAtHail === 1 ? 'day' : 'days'} out of ${meta.portName}`;
    return `By word of the ${vesselKind} ${vesselName}${masterBit}, spoken ${spokenBit} (${outBit}), ${trimmed.charAt(0).toLowerCase()}${trimmed.slice(1)}`;
  }
  const dayWord = meta.ageDays === 1 ? 'day' : 'days';
  const whenBit = meta.ageDays === 0 ? 'earlier today' : `${meta.ageDays} ${dayWord} back`;
  return `When we weighed from ${meta.portName} ${whenBit}, ${trimmed.charAt(0).toLowerCase()}${trimmed.slice(1)} — no word has reached us since unless we speak a passing sail.`;
}

// Historical 1550 Lisboa / Portugal sits under King João III (r. 1521–1557, with Queen Catarina of Austria),
// even when the procedural Castle & Commons board rolls a female house-0 monarch title ("Queen ...").
function isHistoricalLisbon1550(now, town) {
  const placeBlob = [town?.name, now?.where?.name, now?.voyage?.from, now?.realm?.name, now?.realm?.palace, town?.palace].filter(Boolean).join(' ');
  if (!/\b(lisbo[an]?|portugal)\b|pa[cç]o\s+da\s+ribeira|alc[aá][cç]ova/i.test(placeBlob)) return false;
  const rawYear = Number(now?.date?.year);
  const parsedYear = Number.isFinite(rawYear)
    ? rawYear
    : Number((/\b(1[4-7]\d\d)\b/.exec(String(now?.date?.text ?? '')) || [])[1]);
  return !Number.isFinite(parsedYear) || (parsedYear >= 1521 && parsedYear <= 1557);
}

// The questions that fit the moment, most pressing first: no more than `most` of them.
export function mateTopics(about, most = 6) {
  const { mate = null, now = null, near = null, news = [], town = null, market = null, landing = null } = about ?? {};
  const where = now?.where ?? {}, port = where.kind === 'port', topics = [];
  const add = (id, label) => topics.push({ id, label });
  const someone = near?.lastAskedAfter ?? near?.inSight?.[0] ?? near?.atPosts?.[0] ?? null;
  if (landing?.way && !where.ashore) add('ashore', 'How do we get ashore?');
  if (where.ashore && someone) add('who', near.lastAskedAfter ? `Who is ${counselFirst(someone.name)}?` : 'Who is that?');
  if (port) add('port', 'What is this place?');
  if (!port && now?.voyage) { add('where', 'Where are we?'); add('sail', 'How does she sail?'); }
  if (news?.length || now?.voyage?.log?.length) add('news', port ? 'What is the talk?' : 'What of late?');
  if ((port || about?.intel?.stale) && market?.length) add('trade', port ? 'What sells here?' : 'What were prices?');
  if (now?.realm) add('realm', port ? 'Who rules here?' : 'How stood the realm?');
  if (now?.realm?.palace || town?.palace) {
    const monarchTitle = String(now?.realm?.monarch ?? town?.monarch ?? '');
    const royalLabel = isHistoricalLisbon1550(now, town)
      ? 'Where does the King keep court?'
      : /\b(queen|rainha|reina|empress)\b/i.test(monarchTitle)
        ? 'Where does the Queen keep court?'
        : /\b(king|rei|rey|dom|emperor)\b/i.test(monarchTitle)
          ? 'Where does the King keep court?'
          : 'Where does the Crown keep court?';
    add('royal', royalLabel);
  }
  if (now?.ship && (now.ship.foodDays != null || now.captain?.coin != null)) add('stores', 'How are our stores?');
  if (mate?.model && mate.about) { add('self', 'Tell me of yourself'); if (mate.about.spouse || mate.about.children || mate.about.head) add('home', 'Who waits for you at home?'); }
  if (port && where.living && !mate?.model) add('sign', 'Who here would sign on as mate?');
  // The mate's own life gives way first when there is much to ask about the day.
  const order = ['ashore', 'who', 'port', 'where', 'sail', 'trade', 'news', 'sign', 'stores', 'realm', 'royal', 'self', 'home'];
  return topics.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)).slice(0, Math.max(1, most));
}

const SAY = {
  // The way ashore as it stands this moment, in the words of the order the captain would give.
  ashore({ landing }) {
    const at = landing?.port ? ` at ${landing.port}` : '';
    const way = {
      pilot: `${landing?.port ?? 'The port'} lies within a pilot's reach, captain. Take a pilot in, and he will lay her alongside.`,
      moor: `There is a berth in reach${at}, captain. Give the word to moor and go ashore, and we will pass her lines.`,
      'making-fast': 'Her lines are going across now, captain. A moment more.',
      alongside: `She is fast alongside${at}, captain. Go ashore for the port's business: its market, its yard, hands to sign. Or walk the town and see who is about.`,
      boat: `There is no berth in reach${at}, captain, but she lies still enough for the boat. Row ashore for the port's business, or walk the town.`,
      'under-way': 'No berth is in reach, captain, and she has too much way on for the boat. Take the way off her and we will row you in, or lay her close by a pier and we will moor.',
    }[landing?.way];
    if (!way) return 'There is no landing in reach, captain.';
    return landing.keeps === false && landing.way !== 'pilot' ? `${way} Mind, this is not your saved voyage: the port will keep no account with us here, though the town is yours to walk.` : way;
  },
  where({ now }) {
    const v = now.voyage, at = now.where?.reckoned ?? now.where, said = [];
    if (Number.isFinite(at?.lat) && Number.isFinite(at?.lon)) said.push(`By my reckoning we are in ${formatLatitude(at.lat)}, ${formatLongitude(at.lon)}, captain.`);
    else said.push('I have no reckoning to give you, captain.');
    if (v) {
      const out = Number.isFinite(v.daysOut) ? `${Math.max(0, Math.floor(v.daysOut))} ${Math.floor(v.daysOut) === 1 ? 'day' : 'days'} out${v.from ? ` of ${v.from}` : ''}` : '';
      const log = Number.isFinite(v.leagues) && v.leagues > 0 ? `${v.leagues} ${v.leagues === 1 ? 'league' : 'leagues'} on the log` : '';
      if (out || log) said.push(`${[out, log].filter(Boolean).join(', with ')}.`.replace(/^./, (c) => c.toUpperCase()));
      if (v.to) said.push(v.toGo && Number.isFinite(v.toGo.leagues) ? `${v.to} bears ${compassPointName(v.toGo.bearing)}, some ${Math.max(1, Math.round(v.toGo.leagues))} leagues off.` : `We are bound for ${v.to}.`);
      else said.push('You have named no port to make for.');
    }
    return said.join(' ');
  },
  sail({ now }) {
    const ship = now.ship ?? {}, said = [];
    if (Number.isFinite(ship.windFrom)) said.push(`The wind is ${ship.windWords ? ship.windWords + ' ' : ''}from the ${compassPointName(ship.windFrom)}, captain.`);
    if (Number.isFinite(ship.headingDeg)) said.push(`She heads ${compassPointName(ship.headingDeg)}${Number.isFinite(ship.compassCourse) ? `, steering ${compassPointName(ship.compassCourse)} by the compass` : ''}${Number.isFinite(ship.knots) ? `, and makes ${ship.knots < 0.3 ? 'no way' : (Math.round(ship.knots * 10) / 10) + ' knots'}` : ''}.`);
    if (Number.isFinite(ship.windFrom) && Number.isFinite(ship.headingDeg)) said.push(counselPointOfSail(ship.windFrom, ship.headingDeg));
    return said.join(' ') || 'I cannot tell how she lies, captain.';
  },
  stores({ now }) {
    const ship = now.ship ?? {}, captain = now.captain ?? {}, said = [];
    const food = ship.foodDays, water = ship.waterDays;
    if (Number.isFinite(food) && Number.isFinite(water)) {
      said.push(`We have food for ${Math.floor(food)} days and water for ${Math.floor(water)}${ship.hands ? `, with ${ship.hands} hands to feed` : ''}, captain.`);
      if (water < 10 || food < 10) said.push(water <= food ? 'The water is the worry: we must fill the casks soon.' : 'The bread is the worry: we must victual soon.');
    }
    if (Number.isFinite(captain.coin)) said.push(Math.round(captain.coin) === 1 ? 'There is a single coin in the chest.' : `There are ${Math.max(0, Math.round(captain.coin)).toLocaleString('en-US')} ${captain.currency ?? 'coins'} in the chest.`);
    const cargo = (captain.cargo ?? []).filter((one) => one.units > 0);
    said.push(cargo.length ? `In the hold: ${counselList(cargo.map((one) => `${one.units} tonnes of ${String(one.name ?? one.good).toLowerCase()}`))}.` : 'The hold is empty.');
    return said.join(' ');
  },
  port(whole) {
    const { now, town } = whole;
    const name = town?.name ?? now.where?.name;
    if (!town) return name ? `This is ${name}, captain. I know no more of it than the chart does.` : 'I know nothing of this place, captain.';
    const said = [`${name}, captain${town.role === 'seat' && now.realm?.monarch ? `: the seat of ${now.realm.monarch}` : town.kind ? `: ${counselArticle(town.kind)}` : ''}.`];
    const held = [town.people ? `${counselSouls(town.people)} souls` : '', town.walls && town.walls !== 'none' ? `within ${town.walls} walls` : ''].filter(Boolean).join(' ');
    if (held) said.push(`${held.replace(/^./, (c) => c.toUpperCase())}${town.lord ? `, held by ${town.lord}` : ''}${town.garrison > 0 ? `, with ${counselSouls(town.garrison)} men under arms` : ''}.`);
    const trades = Object.entries(town.trades ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([trade]) => trade + 's');
    if (trades.length) said.push(`Most who work here are ${counselList(trades)}.`);
    if (town.tongue) said.push(`They speak ${town.tongue}.`);
    if (town.plague) said.push('There is pestilence in the town: I would not linger.');
    if (town.besieged) said.push('It lies under siege.');
    if (town.hunger > 0.2) said.push('There is hunger here.');
    if (town.unrest > 40) said.push('The streets are restless.'); else if (town.unrest < 15 && town.prosperity >= 50) said.push('It is a quiet town, and does well enough.');
    return wrapStaleCounsel(whole, said.join(' '));
  },
  news(whole) {
    const { now, news } = whole;
    const talk = (news ?? []).filter((line) => line?.text), told = talk.filter((line) => line.cat !== 'trade').slice(-3);
    const lines = (told.length ? told : talk.slice(-3)).map((line) => line.text.replace(/\s+$/, '').replace(/([^.!?])$/, '$1.'));
    if (lines.length) return wrapStaleCounsel(whole, `The talk is this, captain. ${lines.join(' ')}`);
    const log = (now.voyage?.log ?? []).slice(-2).map((line) => String(line?.text ?? line).replace(/([^.!?])$/, '$1.'));
    if (resolveStaleMeta(whole)) {
      return wrapStaleCounsel(whole, `All had been quiet ashore.${log.length ? ' ' + log.join(' ') : ''}`);
    }
    return log.length ? `Nothing but what is in the log, captain. ${log.join(' ')}` : 'I have heard nothing new, captain.';
  },
  realm(whole) {
    const { now } = whole;
    const realm = now.realm;
    if (!realm) return 'I do not know who holds this coast, captain.';
    const said = [`${realm.monarch ?? 'No one I can name'} rules${realm.name ? ` ${realm.name}` : ''}${realm.places ? `: ${realm.places} towns and villages` : ''}${realm.people ? ` and ${counselSouls(realm.people)} souls` : ''}.`];
    if (Number.isFinite(realm.treasury)) said.push(`The royal treasury held ${Math.round(realm.treasury).toLocaleString('en-US')} crowns.`);
    if (Number.isFinite(realm.legitimacy)) said.push(realm.legitimacy >= 65 ? 'The crown\'s right is not questioned.' : realm.legitimacy >= 40 ? 'There are those who mutter at the crown\'s right.' : 'Few think the crown rightly held.');
    said.push(realm.war ? 'The realm is at war.' : 'The realm is at peace.');
    if (Array.isArray(realm.feuds) && realm.feuds.length) said.push(`The great houses feud: ${realm.feuds.length} ${realm.feuds.length === 1 ? 'quarrel' : 'quarrels'} that I know of.`);
    if (realm.plague) said.push('There is pestilence in the land.');
    if (realm.priceLevel > 1.15) said.push('Prices run high this year.'); else if (realm.priceLevel < 0.85) said.push('Prices are low this year.');
    return wrapStaleCounsel(whole, said.join(' '));
  },
  royal(whole) {
    const { now, town } = whole;
    const realm = now.realm ?? {};
    const monarch = realm.monarch || town?.monarch || 'the Sovereign of the Realm';
    const placeName = town?.name || now.where?.name || now.voyage?.from || 'this port';
    const palaceLabel = String(realm.palace || town?.palace || '');
    const isLisbon = /lisbo[an]?/i.test(placeName) || /pa[çc]o da ribeira|terreiro do pa[çc]o/i.test(palaceLabel);
    if (isLisbon) {
      const base = `In Lisboa the Crown keeps court down by the Tagus at the waterfront Paço da Ribeira on Terreiro do Paço, right beside the Casa da Índia and the Ribeira das Naus — where King Manuel I brought the royal household down from the hilltop Alcáçova of Castelo de São Jorge in 1511, and where King João III and Queen Catarina of Austria keep the royal apartments, while the old Paço da Alcáçova (Alcázar de Lisboa) still crowns the castle hill above Alfama. In our realm's rolls, ${monarch} reigns and walks between the Paço da Ribeira terrace and the Alcáçova Keep.`;
      return wrapStaleCounsel(whole, base);
    }
    if (palaceLabel || realm.monarch) {
      const seatBit = palaceLabel ? ` at ${palaceLabel}` : '';
      const base = `Here in ${placeName}, ${monarch} holds seat${seatBit}${realm.name ? ` for ${realm.name}` : ''}.`;
      return wrapStaleCounsel(whole, base);
    }
    return `I know of no royal palace at ${placeName}, captain; in Lisboa the Crown keeps court at the waterfront Paço da Ribeira on Terreiro do Paço and the hilltop Alcáçova of Castelo de São Jorge.`;
  },
  trade(whole) {
    const { now, market } = whole;
    const coin = now.captain?.currency ?? 'coins', quotes = (market ?? []).filter((one) => one.usual > 0);
    if (!quotes.length) return 'I have seen no merchant\'s list here, captain.';
    const cheap = quotes.filter((one) => one.offered && one.buy / one.usual < 0.97).sort((a, b) => a.buy / a.usual - b.buy / b.usual).slice(0, 2);
    const dear = quotes.filter((one) => one.sell / one.usual > 1.03 && !cheap.includes(one)).sort((a, b) => b.sell / b.usual - a.sell / a.usual).slice(0, 2);
    const priced = (list, side) => counselList(list.map((one) => `${String(one.name).toLowerCase()} (${one[side]})`));
    const said = [];
    if (cheap.length) said.push(`${priced(cheap, 'buy').replace(/^./, (c) => c.toUpperCase())} ${cheap.length > 1 ? 'are' : 'is'} cheap here, captain, in ${coin} the tonne.`);
    if (dear.length) said.push(`They pay well for ${priced(dear, 'sell')}.`);
    for (const one of quotes.filter((q) => q.held > 0).slice(0, 3)) said.push(`Our ${String(one.name).toLowerCase()} would fetch ${one.sell}${one.sell / one.usual > 1.03 ? ': a good price' : one.sell / one.usual < 0.97 ? ': I would carry it on' : ''}.`);
    if (!said.length) {
      const sample = quotes.slice(0, 3);
      if (resolveStaleMeta(whole) && sample.length) {
        said.push(`Quoted in ${coin} the tonne: ${priced(sample, 'buy')}.`);
      }
    }
    return wrapStaleCounsel(whole, said.join(' ') || 'Nothing here is priced out of the common, captain.');
  },
  who({ near, mate }) {
    const someone = near?.lastAskedAfter ? [...(near.inSight ?? []), ...(near.atPosts ?? [])].find((one) => one.id === near.lastAskedAfter.id) ?? near.lastAskedAfter : near?.inSight?.[0] ?? near?.atPosts?.[0];
    if (!someone) return 'I see no one I can name, captain.';
    const said = [`That is ${someone.name}${someone.role ? `, ${counselArticle(someone.role)}` : ''}${Number.isFinite(someone.age) && !someone.role ? `, ${someone.age}` : ''}${Number.isFinite(someone.age) && someone.role ? ` of ${someone.age}` : ''}.`];
    if (someone.doing && someone.doing !== 'indoors') said.push(`${someone.sex === 'f' ? 'She' : someone.sex === 'm' ? 'He' : 'They'} ${someone.sex ? 'is' : 'are'} ${someone.doing}.`);
    if (mate?.model && mate.port && mate.port === near?.place) said.push('One of my own town.');
    return said.join(' ');
  },
  self({ mate }) {
    const about = mate.about ?? {}, said = [`${mate.name}, captain${mate.role ? `: ${counselArticle(mate.role)}${mate.port ? ` of ${mate.port}` : ''} before I was your mate` : mate.port ? `, of ${mate.port}` : ''}.`];
    const born = /^Born (\w+) \d+, AD (\d+)/.exec(about.born ?? '');
    if (born) said.push(`I was born in the ${born[1].toLowerCase()} of ${born[2]}.`);
    if (about.home) said.push(`My house is ${about.home}.`);
    const nature = String(about.nature ?? '').split(/\s*,\s*/).filter(Boolean);
    if (nature.length) said.push(`They will tell you I am ${counselList(nature)}.`);
    if (about.learning) said.push(`For learning I have ${about.learning}.`);
    return said.join(' ');
  },
  home({ mate }) {
    const about = mate.about ?? {}, said = [], children = String(about.children ?? '').split(/\s*,\s*/).filter(Boolean).map(counselFirst);
    if (about.spouse) said.push(`${about.spouse}, my ${mate.sex === 'f' ? 'husband' : 'wife'}${children.length ? `, and our ${counselList(children)}` : ''}.`);
    else if (children.length) said.push(`My ${counselList(children)}.`);
    const head = String(about.head ?? '').split(';')[0].trim();
    if (head && head !== mate.name) said.push(`${head === about.spouse ? counselFirst(head) : head} keeps the household while I am at sea.`);
    else if (head && (about.spouse || children.length)) said.push('The household is mine, and they keep it for me.');
    return said.join(' ') || 'No one, captain. The ship is my house now.';
  },
};

SAY.town = SAY.port;
SAY.market = SAY.trade;

export function mateMatchTopic(question) {
  const q = String(question ?? '').trim();
  if (!q) return null;
  if (Object.hasOwn(SAY, q)) return q;
  if (ROYAL_TOPIC_RE.test(q)) return 'royal';
  if (/\b(prices?|market|sells?|buys?|trade|merchants?|dear|cheap|grain|wine|fish|spice|salt|cloth|sugar|timber)\b/i.test(q)) return 'trade';
  if (/\b(news|talk|rumou?rs?|annals|lately|of\s+late|chronicle|events?|happened)\b/i.test(q)) return 'news';
  if (/\b(rules?|ruler|treasury|realm|peace|war|feuds?|legitimacy)\b/i.test(q)) return 'realm';
  if (/\b(where\s+are\s+we|reckoning|latitude|longitude|bearing|leagues)\b/i.test(q)) return 'where';
  if (/\b(wind|sails?|knots|heading|point\s+of\s+sail|irons)\b/i.test(q)) return 'sail';
  if (/\b(stores|food|water|victuals?|provisions|chest|coins?|hold)\b/i.test(q)) return 'stores';
  if (/\b(ashore|landing|moor|berth|pier)\b/i.test(q)) return 'ashore';
  if (/\b(town|city|port|place|lisbon|lisboa|walls|garrison|population)\b/i.test(q)) return 'port';
  if (/\b(yourself|born|learning|who\s+are\s+you)\b/i.test(q)) return 'self';
  if (/\b(wife|husband|children|family|household|waits\s+for\s+you)\b/i.test(q)) return 'home';
  if (/\b(who\s+is|standing)\b/i.test(q)) return 'who';
  return 'news';
}

// The mate's answer to one of the questions, in their own words. null for a question that is not one of these.
export function mateCounsel(id, about) {
  if (!Object.hasOwn(SAY, id)) return null;
  const whole = { mate: null, now: {}, near: null, news: [], town: null, market: null, landing: null, intel: null, ...about };
  whole.now ??= {};
  return SAY[id](whole);
}

// Free-text or topic-id question answered strictly from the First Mate's bounded `about` knowledge.
export function mateReply(question, about) {
  const topic = mateMatchTopic(question);
  if (!topic) return 'I cannot say, captain.';
  return mateCounsel(topic, about) ?? 'I cannot say, captain.';
}

// One who might sign on, as a line to choose them by, and as the mate tells of them.
export const mateCandidateLine = (one) => `${one.name}, ${one.age}${one.role ? `, ${one.role}` : ''}`;
export function mateCandidateAccount(one) {
  const said = [`${one.name}: ${one.role ? `${counselArticle(one.role)} of ${one.age}` : `${one.age}, of no trade`}${one.home ? `, of ${one.home}` : ''}.`];
  if (one.kin?.length) said.push(one.kin.map((line) => line.replace(/^(\w[\w ]*): /, (all, key) => key.toLowerCase() + ' ')).join('; ').replace(/^./, (c) => c.toUpperCase()) + '.');
  if (one.nature) said.push(`They say ${one.sex === 'f' ? 'she' : one.sex === 'm' ? 'he' : 'they'} ${one.sex ? 'is' : 'are'} ${counselList(one.nature.split(/\s*,\s*/).filter(Boolean))}.`);
  if (one.learning) said.push(`Learning: ${one.learning}.`);
  return said.join(' ');
}
// What is kept of a mate's own card for when they are far from the model that holds it.
export function mateAbout(card) {
  const facts = card?.facts ?? {};
  return { born: card?.life?.[0] ?? '', home: facts.Home ?? '', spouse: facts.Husband ?? facts.Wife ?? '', children: facts.Children ?? '', head: facts['Household of'] ?? '', nature: card?.nature ?? '', learning: card?.learning ?? '' };
}
