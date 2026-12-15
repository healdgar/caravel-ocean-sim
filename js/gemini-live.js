// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Real-time bidirectional voice & text conversations with any human NPC in Waterworld via Gemini 4 Live
// (`models/gemini-4-live`), authenticated with short-lived single-use ephemeral tokens minted by `/api/live-token`
// (the API key never touches the browser). Pipes streaming 24 kHz PCM directly into `facialSpeech`'s WebAudio
// AnalyserNode so jaw/lip visemes, eyebrows, Duchenne cheek-tension eye squinting, head nods, and gaze animate live.
import { buildCharacterVoiceProfile } from './facial-speech.js';

export const GEMINI_LIVE_IN_RATE = 16000;
export const GEMINI_LIVE_OUT_RATE = 24000;

/**
 * Downsamples mono Float32 audio (`[-1, 1]`) from the browser's AudioContext sampleRate to 16 kHz Int16LE PCM
 * and encodes as base64 for `realtimeInput.audio`.
 */
export function downsampleFloat32ToInt16Base64(input, inputRate = 48000, targetRate = GEMINI_LIVE_IN_RATE) {
  if (!input || !input.length) return '';
  const ratio = Math.max(1, inputRate / targetRate);
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const bytes = new Uint8Array(outLen * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    const s = Math.max(-1, Math.min(1, input[i0] + (input[i1] - input[i0]) * frac));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
  }
  return btoa(bin);
}

/**
 * Decodes base64 24 kHz 16-bit signed little-endian mono PCM into a Float32Array (`[-1, 1]`).
 */
export function decodePcm24kBase64ToFloat32(base64) {
  if (!base64) return new Float32Array(0);
  const bin = atob(base64);
  const nSamples = Math.floor(bin.length / 2);
  const bytes = new Uint8Array(nSamples * 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(nSamples);
  for (let i = 0; i < nSamples; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

const LIVE_TRADE_ROLE_RE = /\b(merchant|trader|factor|draper|spicer|grocer|chandler|vintner|baker|butcher|fishmonger|salter|fisher|potter|tanner|weaver|tailor|shoemaker|smith|goldsmith|apothecar|herbalist|miller|brewer|farmer|stall|vendor|shop|market|clothier|mercer|furrier|candlemaker|oilman)\b/i;
const LIVE_SHIPYARD_ROLE_RE = /\b(shipwright|carpenter|roper|cooper|wright|caulker|boatman|sailmaker|timber|spar)\b/i;
const LIVE_TAVERN_ROLE_RE = /\b(taverner|innkeeper|alewife|publican|host|tapster|barman|tavern)\b/i;
const LIVE_HARBOUR_ROLE_RE = /\b(harbour|harbor|custom|clerk|scribe|bailiff|magistrate|alderman|governor|constable|guard|soldier|watch|centinela|alabardero|vigía|artillero|captain of the guard|commander|official|sheriff|provost|mayor|noble|lord)\b/i;

/**
 * Classifies what game actions an NPC is physically and socially authorized to execute via voice.
 * - First Mate: ALL ship navigation, mooring/cast-off, turning, waypoints, time warp, stories & views.
 * - Regular Crew Mate: ONLY their specific shipboard job (never ship navigation or passage warp).
 * - Ashore Tradespeople / Shipwrights / Taverners / Officials: verbal buying/selling, provisions,
 *   repairs, crew hiring, charters, and First Mate town leads/recruitment.
 */
export function classifyNpcVoiceAuthority({
  role = '',
  isFirstMate = false,
  isCrew = false,
  isCrewOrMate = false,
  canRecruitMate = false,
  canRecruitDeckhand = false,
  hasLivePort = false,
  isAshore = false,
} = {}) {
  const r = String(role || '').toLowerCase();
  const effectiveFirstMate = Boolean(isFirstMate || (isCrewOrMate && !isCrew && /\bfirst mate\b|\bmate\b/.test(r)));
  const effectiveCrew = Boolean(!effectiveFirstMate && (isCrew || isCrewOrMate));

  if (effectiveFirstMate) {
    return {
      kind: 'first-mate',
      crewJob: 'first-mate',
      canNavigate: true,
      canWarp: true,
      canStories: true,
      canSails: true,
      canCastOffOrAnchor: true,
      canSteerHelm: true,
      canGunnery: true,
      canLookout: true,
      canJuryRepair: true,
      canTrade: false,
      canShipyard: false,
      canTavern: false,
      canCharters: false,
      canRecruitMate: false,
      canRecruitDeckhand: false,
      canShareMateLeads: Boolean(hasLivePort && isAshore),
      canToggleHud: true,
    };
  }

  if (effectiveCrew) {
    let crewJob = 'deckhand';
    if (/boatswain|bosun|anchor|foredeck|bow/.test(r)) crewJob = 'boatswain';
    else if (/helmsman|helm|tiller|quartermaster/.test(r)) crewJob = 'helmsman';
    else if (/carpenter|caulker|cooper/.test(r)) crewJob = 'carpenter';
    else if (/lookout|watch|masthead|top/.test(r)) crewJob = 'lookout';
    else if (/gunner|artillero|cannon|master-at-arms/.test(r)) crewJob = 'gunner';
    else if (/sail|foremast|mainmast|mizzen|waist|sheet|tack|brace|topman/.test(r)) crewJob = 'sailmaker';

    return {
      kind: 'crew',
      crewJob,
      canNavigate: false,
      canWarp: false,
      canStories: false,
      canSails: crewJob === 'boatswain' || crewJob === 'sailmaker' || crewJob === 'deckhand',
      canCastOffOrAnchor: crewJob === 'boatswain',
      canSteerHelm: crewJob === 'helmsman',
      canGunnery: crewJob === 'gunner',
      canLookout: crewJob === 'lookout',
      canJuryRepair: crewJob === 'carpenter',
      canTrade: false,
      canShipyard: false,
      canTavern: false,
      canCharters: false,
      canRecruitMate: false,
      canRecruitDeckhand: false,
      canShareMateLeads: false,
      canToggleHud: true,
    };
  }

  const isTavern = LIVE_TAVERN_ROLE_RE.test(r);
  const isShipyard = LIVE_SHIPYARD_ROLE_RE.test(r);
  const isHarbour = LIVE_HARBOUR_ROLE_RE.test(r);
  const isMerchant = LIVE_TRADE_ROLE_RE.test(r);
  const kind = isTavern ? 'taverner' : isShipyard ? 'shipwright' : isHarbour ? 'harbourmaster' : isMerchant ? 'merchant' : 'citizen';

  return {
    kind,
    crewJob: null,
    canNavigate: false,
    canWarp: false,
    canStories: true,
    canSails: false,
    canCastOffOrAnchor: false,
    canSteerHelm: false,
    canGunnery: false,
    canLookout: false,
    canJuryRepair: false,
    canTrade: Boolean(hasLivePort && (isMerchant || isShipyard || isTavern)),
    canShipyard: Boolean(hasLivePort && isShipyard),
    canTavern: Boolean(hasLivePort && isTavern),
    canCharters: Boolean(hasLivePort && isHarbour),
    canRecruitMate: Boolean(canRecruitMate),
    canRecruitDeckhand: Boolean(canRecruitDeckhand),
    canShareMateLeads: Boolean(hasLivePort),
    canToggleHud: true,
  };
}

/**
 * Builds the non-blocking function declarations offered to Gemini 4 Live for an engaged NPC,
 * strictly gated by the NPC's actual role and authority.
 */
export function buildNpcLiveTools(opts = {}) {
  const auth = opts?.authority ?? classifyNpcVoiceAuthority(opts);
  const tools = [
    {
      name: 'get_world_status',
      description: 'Read live ship heading, wind, berth, stores, purse, hold cargo, charted waypoints, recent port news, and harbour prices so your answer stays grounded in current facts.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: {} },
    },
  ];

  if (auth.canCastOffOrAnchor) {
    tools.push({
      name: 'cast_off_or_dock',
      description: auth.canNavigate
        ? 'Cast off mooring lines, moor to quay, drop/weigh anchor, go ashore/walk town, return aboard ship, or hire a harbour pilot in/out.'
        : 'Handle deck lines and ground tackle as ordered by the captain: cast off lines, moor alongside, drop anchor, or weigh anchor.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: auth.canNavigate
              ? ['cast_off', 'moor', 'drop_anchor', 'weigh_anchor', 'go_ashore', 'board_ship', 'hire_pilot_out', 'hire_pilot_in']
              : ['cast_off', 'moor', 'drop_anchor', 'weigh_anchor'],
            description: 'Deck line, anchor, or landing action to execute.',
          },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canSails) {
    tools.push({
      name: 'set_sail_trim',
      description: 'Execute a sail-handling order from the captain aboard ship: full canvas, reef/reduced, storm canvas, heave to, furl all sail, or transfer lateen yards.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          trim: { type: 'STRING', enum: ['full', 'reduced', 'reef', 'storm', 'hove', 'furl', 'transfer'], description: 'Requested sail state.' },
        },
        required: ['trim'],
      },
    });
  }

  if (auth.canSteerHelm) {
    tools.push({
      name: 'steer_helm',
      description: auth.canNavigate
        ? 'Steer the ship: set a compass/true course (e.g. "WSW" or 245), turn port/starboard by degrees, come about (tack), keep her so, or hand the helm back to the captain.'
        : 'Obey an immediate helm/rudder order: hold a heading, turn port or starboard by degrees, tack, or keep her steady as she goes. (Does not plot routes or navigate to ports.)',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['set_course', 'turn_relative', 'tack', 'keep_her_so', 'manual_helm'], description: 'Helm manoeuvre.' },
          bearing: { type: 'STRING', description: 'Compass point (e.g. N, NNE, WSW, SE) or degrees 0-359 for set_course.' },
          deltaDegrees: { type: 'NUMBER', description: 'Relative turn in degrees for turn_relative: positive = starboard/right, negative = port/larboard/left.' },
          beat: { type: 'BOOLEAN', description: 'Whether to tack automatically if course lies upwind.' },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canNavigate) {
    tools.push({
      name: 'navigate_to_place',
      description: 'Plot a direct course, add a charted waypoint, sail the charted waypoint route, or clear waypoints to a named port/island (e.g. Madeira, Cádiz, Azores, Saba, Lisbon) or coordinates.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          mode: { type: 'STRING', enum: ['direct', 'add_waypoint', 'sail_waypoints', 'clear_waypoints'], description: 'Direct rhumb course or waypoint route action.' },
          targetName: { type: 'STRING', description: 'Named port, island, or landmark (e.g. "Madeira", "Cádiz", "Azores", "Saba").' },
          lat: { type: 'NUMBER', description: 'Optional latitude in degrees if navigating to coordinates.' },
          lon: { type: 'NUMBER', description: 'Optional longitude in degrees if navigating to coordinates.' },
        },
        required: ['mode'],
      },
    });
    tools.push({
      name: 'take_celestial_sight',
      description: 'Shoot the noon sun with the astrolabe or Polaris with the cross-staff to fix the ship latitude on the sea chart.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: {} },
    });
  }

  if (auth.canWarp) {
    tools.push({
      name: 'set_time_warp',
      description: 'Pass voyage time at sea (deck 1x, watch 60x, passage 600x, crossing 3600x). Call when the captain asks to speed up time, stand watch, make passage, cross the ocean, or slow back to real time.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          tier: { type: 'STRING', enum: ['deck', 'watch', 'passage', 'crossing'], description: 'Time rate tier.' },
        },
        required: ['tier'],
      },
    });
  }

  if (auth.canGunnery) {
    tools.push({
      name: 'gunnery_order',
      description: 'Carry out a gunnery order: run out/load guns, fire port broadside, fire starboard broadside, or secure the battery.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['fire_port', 'fire_starboard', 'load', 'secure'] },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canJuryRepair) {
    tools.push({
      name: 'ship_maintenance',
      description: 'Inspect hull, leaks, and rigging condition, or execute emergency jury-repairs at sea using timber aboard.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['damage_report', 'jury_repair'] },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canNavigate || auth.canLookout || auth.canToggleHud) {
    const views = auth.canNavigate
      ? ['chart', 'spyglass', 'crows_nest', 'deck', 'ship_orbit', 'port_panel', 'minimal_hud', 'full_hud', 'toggle_hud']
      : auth.canLookout
        ? ['spyglass', 'crows_nest', 'deck', 'minimal_hud', 'full_hud', 'toggle_hud']
        : ['minimal_hud', 'full_hud', 'toggle_hud'];
    tools.push({
      name: 'open_or_close_view',
      description: auth.canNavigate
        ? 'Open or close the sea chart, spyglass, crow’s nest, port panel, or hide/show HUD buttons for clean voice-first immersion.'
        : auth.canLookout
          ? 'Raise or lower the spyglass, climb to the crow’s nest, or hide/show HUD buttons.'
          : 'Hide or show interface buttons and panels when the captain asks for a clean or full HUD.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          view: { type: 'STRING', enum: views },
          open: { type: 'BOOLEAN', description: 'True to open/enable, false to close/disable.' },
        },
        required: ['view'],
      },
    });
  }

  if (auth.canTrade || auth.canShipyard || auth.canTavern || auth.canCharters) {
    tools.push({
      name: 'get_port_market',
      description: 'Read exact current harbour buy/sell cargo prices, captain’s purse, cargo in hold, hold capacity, provisions/repair quotes, and available charters.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: {} },
    });
  }

  if (auth.canTrade) {
    tools.push({
      name: 'trade_cargo',
      description: 'Buy or sell cargo tonnes directly with the captain at current harbour prices when the captain verbally agrees to buy or sell a good (e.g. wine, salt, olive oil, spices, sugar, cloth, timber, iron, or "all" when selling).',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['buy', 'sell'], description: 'Buy from port into ship hold, or sell from ship hold to port.' },
          good: { type: 'STRING', description: 'Good id or common name (e.g. "wine", "spices", "olive oil", "salt", "cloth", "sugar", "timber", "iron", or "all" for selling all cargo).' },
          tonnes: { type: 'NUMBER', description: 'Tonnes to trade. Omit or pass 0 when selling all held tonnes of that good.' },
        },
        required: ['action', 'good'],
      },
    });
    tools.push({
      name: 'buy_provisions',
      description: 'Sell the captain fresh ship provisions (biscuit, salt meat, water casks to cure scurvy) or powder & shot when the captain asks to stock up.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          kind: { type: 'STRING', enum: ['provisions', 'ordnance'], description: 'Provisions (food & water) or ordnance (powder & shot).' },
        },
        required: ['kind'],
      },
    });
  }

  if (auth.canShipyard) {
    tools.push({
      name: 'shipyard_service',
      description: 'Quote or carry out hull/rigging repairs or ship refits at the yard when the captain asks.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['quote', 'repair_hull', 'buy_refit'] },
          refitId: { type: 'STRING', description: 'Optional refit id for buy_refit.' },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canTavern) {
    tools.push({
      name: 'tavern_service',
      description: 'Pour a round of wine/ale for the ship’s crew (15 coin, boosts morale) or round up replacement deckhands from the taproom.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['buy_round', 'hire_crew'] },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canCharters) {
    tools.push({
      name: 'manage_charters',
      description: 'List, accept, or deliver harbour charters/bounties, hire a harbour pilot, or arrange Crown pardons and Letters of Marque.',
      behavior: 'NON_BLOCKING',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['list', 'accept', 'deliver', 'hire_pilot', 'buy_pardon', 'buy_marque'] },
          charterId: { type: 'STRING', description: 'Optional charter id (or omit to pick the first matching offer/ready charter).' },
        },
        required: ['action'],
      },
    });
  }

  if (auth.canShareMateLeads) {
    tools.push({
      name: 'get_first_mate_leads',
      description: 'Recall real townsfolk in this port who are rumoured to be skilled mariners or strong candidates for First Mate, with their trades, neighbourhoods, and reputations.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: {} },
    });
  }

  if (auth.canRecruitMate) {
    tools.push({
      name: 'sign_on_as_first_mate',
      description: 'Sign articles and join the captain as First Mate right now, ONLY if the captain explicitly invites you to sign on as First Mate and you agree.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: {} },
    });
  }

  if (auth.canRecruitDeckhand) {
    tools.push({
      name: 'sign_on_as_deckhand',
      description: 'Sign on as an ordinary deckhand aboard the captain’s ship for the standard hand bounty, ONLY if the captain explicitly asks you to sign on as a hand.',
      behavior: 'NON_BLOCKING',
      parameters: { type: 'OBJECT', properties: {} },
    });
  }

  tools.push({
    name: 'perform_beat',
    description: 'Physically act out a live gesture and facial expression on your 3D body while speaking (e.g. wave a greeting, point toward a ship/harbor/compass bearing, shrug skeptically with a raised eyebrow, give a thumbs-up, raise a halting palm, tap your chest sincerely, or pump a fist). Non-blocking; call freely when a strong physical beat suits your line.',
    behavior: 'NON_BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        gesture: {
          type: 'STRING',
          enum: ['wave', 'point', 'shrug', 'thumbs_up', 'stop', 'fist', 'open_palm', 'count', 'think', 'heart', 'beat'],
          description: 'Physical upper-body & hand gesture to perform right now.',
        },
        emotion: {
          type: 'STRING',
          enum: ['warm', 'amused', 'skeptical', 'grave', 'angry', 'surprised', 'neutral'],
          description: 'Optional whole-face emotional colour (raises eyebrow, narrows eyes, flares nostrils, or smiles).',
        },
        target: {
          type: 'STRING',
          enum: ['north', 'south', 'east', 'west', 'ship', 'harbor', 'sea'],
          description: 'Optional real-world direction or landmark to point toward when gesture is "point".',
        },
      },
      required: ['gesture'],
    },
  });

  tools.push({
    name: 'end_conversation',
    description: 'End this conversation and walk away ONLY when: (1) the captain explicitly dismisses you or bids farewell ("dismissed"), (2) the captain insults, threatens, or provokes you enough that you break off contact in anger ("angered"), or (3) you are genuinely pressed for time on urgent duties after multiple exchanges and have apologized before taking your leave ("pressed_for_time"). NEVER call this after your first response or while the captain is still conversing normally.',
    behavior: 'NON_BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        reason: {
          type: 'STRING',
          enum: ['dismissed', 'angered', 'pressed_for_time'],
          description: 'Why the conversation is ending.',
        },
        farewellNote: {
          type: 'STRING',
          description: 'Brief plain description of how you depart (e.g. "stormed off in anger", "hurried back to the fish stalls", "tipped cap and returned to work").',
        },
      },
      required: ['reason'],
    },
  });

  return tools;
}

/**
 * Assesses an NPC's realistic 1550 schedule urgency / patience from their role, current errand,
 * temperament, time of day, and whether the captain recently angered them.
 */
export function assessNpcTimePressure({ role = '', doing = '', worldContext = {}, card = null, authority = null } = {}) {
  const r = String(role || '').toLowerCase();
  const d = String(doing || '').toLowerCase();
  const nature = String(card?.nature || '').toLowerCase();
  const kind = authority?.kind || 'citizen';
  const recentlyAngered = Boolean(worldContext?.recentlyAngered);

  if (kind === 'first-mate') {
    return {
      level: 'unhurried',
      recentlyAngered,
      note: 'As First Mate, you stand at the captain’s disposal for as long as the captain wants to speak or give orders — stay engaged until explicitly dismissed (or provoked beyond endurance).',
    };
  }
  if (kind === 'crew') {
    return {
      level: 'steady',
      recentlyAngered,
      note: 'You are aboard ship on watch; stay attentive and keep talking as long as the captain speaks to you until the captain dismisses you back to your station (or severely abuses you).',
    };
  }
  if (kind === 'taverner' || kind === 'merchant') {
    return {
      level: 'unhurried',
      recentlyAngered,
      note: 'Talking with a ship’s captain is good business — you are glad to converse for as long as they wish until they dismiss you, unless they insult, cheat, or threaten you.',
    };
  }

  let score = 0;
  if (/cart|haul|load|porter|courier|messenger|baker|fisher|boatman|smith|soldier|watch|guard|constable|bailiff/.test(r)) score += 1;
  if (/hurry|hauling|carrying|delivery|errand|watch|patrol|market|quay|heading home|dusk|evening/.test(d)) score += 1;
  if (/hasty|impatient|brisk|short-tempered|proud|fierce|stern|busy/.test(nature)) score += 1;
  if (/patient|gentle|easy|kind|idle|cheerful|curious|talkative/.test(nature)) score -= 1;

  const hour = Number(worldContext?.now?.date?.hour);
  if (Number.isFinite(hour) && (hour >= 18 || hour <= 6)) score += 1;

  if (score >= 2) {
    return {
      level: 'pressed',
      recentlyAngered,
      note: 'You have real duties pressing on you today (work, tide, watch, or household errands). Still answer the captain courteously for several turns (never walk off after 1 or 2 replies), but if kept idling on small talk for 4–6+ turns without real business (like trade or a First Mate offer), politely apologize that time presses you and call end_conversation(reason="pressed_for_time").',
    };
  }
  return {
    level: 'steady',
    recentlyAngered,
    note: 'You have time to spare for a captain in port — stay stopped and keep talking across as many turns as they wish until they dismiss you, unless they seriously insult or threaten you.',
  };
}

/**
 * Constructs a rich, historically grounded AD 1550 systemInstruction for ANY human in Waterworld
 * (First Mate, deckhand, fort guard, market vendor, or Castle & Commons townsperson), sharing the exact
 * voice/accent/background grounding used by `buildCharacterVoiceProfile`.
 */
export function buildNpcLiveInstruction({ character = {}, card = null, doing = '', worldContext = {}, authority = null } = {}) {
  const profile = buildCharacterVoiceProfile(character, worldContext, null);
  const name = String(character.name || 'Townsperson').trim();
  const role = String(character.role || profile.role || 'citizen').trim();
  const age = Number.isFinite(Number(character.age)) ? Math.round(Number(character.age)) : profile.age;
  const sexWord = profile.sex === 'female' ? 'woman' : 'man';
  const portName = String(character.port || worldContext?.town?.name || worldContext?.here || 'Lisboa').trim();
  const shipName = String(worldContext?.now?.voyage?.shipName || worldContext?.ship?.name || 'the caravel').trim();
  const dateText = String(worldContext?.now?.date?.text || worldContext?.now?.date || worldContext?.date || 'AD 1550').trim();
  const auth = authority ?? classifyNpcVoiceAuthority({ role });

  const lines = [
    `VOICE & ACCENT PERFORMANCE (MANDATORY ON EVERY SINGLE TURN):`,
    `- You are a native ${profile.tongue} speaker from ${portName} (${age}-year-old ${sexWord}).`,
    `- Speak English with a ${profile.vocalCues || profile.accent}. Maintain this authentic ${profile.tongue} accent consistently on EVERY single reply — NEVER drift into flat General American or modern British English, even when the captain speaks American English to you.`,
    profile.phrases ? `- Sprinkle occasional natural period expressions from ${profile.tongue} (such as: ${profile.phrases}) while keeping your spoken English clear to the captain.` : `- Keep your vocal rhythm grounded in your ${profile.tongue} heritage while speaking clearly to the captain.`,
    `Identity: You are ${name}, a ${age}-year-old ${sexWord} living in the year 1550 (${dateText}), currently in ${portName}.`,
    `Role / calling: ${role}.`,
  ];
  if (doing) lines.push(`Right now, the captain has just approached you while you were: ${doing}.`);

  // Ground in Castle & Commons real soul card facts whenever available
  const facts = card?.facts ?? {};
  const factLines = Object.entries(facts)
    .filter(([, v]) => v && String(v).trim())
    .slice(0, 14)
    .map(([k, v]) => `- ${k}: ${v}`);
  if (factLines.length) {
    lines.push('Your true life record (never contradict these facts):', ...factLines);
  }
  if (card?.household?.length > 1) {
    lines.push('Household members: ' + card.household.map((m) => `${m.name} (${m.age}, ${m.place})`).join('; ') + '.');
  }
  const skills = (character.skills?.length ? character.skills : card?.skills) || [];
  if (skills.length) {
    lines.push('Skills: ' + skills.map((s) => `${s.skill} (${s.ability})`).join(', ') + '.');
  }
  const nature = String(character.about?.nature || card?.nature || '').trim();
  if (nature) lines.push(`Appearance & bearing: ${nature}.`);
  const learning = String(character.about?.learning || card?.learning || '').trim();
  if (learning) lines.push(`Learning: ${learning}.`);
  if (card?.life?.length) {
    lines.push('Key memories from your life: ' + card.life.slice(-5).join(' | '));
  }

  // Ground in live voyage, berth, weather, news, trade & mate leads context
  const wBits = [];
  if (worldContext?.town?.name) wBits.push(`Port: ${worldContext.town.name}`);
  if (worldContext?.town?.ruler) wBits.push(`Ruler: ${worldContext.town.ruler}`);
  if (worldContext?.town?.palace) wBits.push(`Court: ${worldContext.town.palace}`);
  if (worldContext?.town?.weather) wBits.push(`Weather: ${worldContext.town.weather}`);
  if (worldContext?.now?.berth?.inReach) wBits.push(`A berth is open and within reach at ${worldContext.now.berth.port || portName}`);
  const ship = worldContext?.now?.ship;
  if (ship) {
    if (Number.isFinite(ship.headingDeg)) wBits.push(`Ship (${shipName}) heading ${Math.round(ship.headingDeg)}°, making ${ship.knots ?? 0} kn`);
    if (Number.isFinite(ship.waterDays) || Number.isFinite(ship.foodDays)) {
      wBits.push(`Ship stores: ~${Math.round(ship.waterDays ?? 0)} days water, ~${Math.round(ship.foodDays ?? 0)} days food`);
    }
  }
  const stores = worldContext?.now?.stores;
  if (!ship && stores && (Number.isFinite(stores.waterDays) || Number.isFinite(stores.foodDays))) {
    wBits.push(`Ship (${shipName}) stores: ~${Math.round(stores.waterDays ?? 0)} days water, ~${Math.round(stores.foodDays ?? 0)} days food`);
  }
  const cap = worldContext?.now?.captain;
  if (cap && Number.isFinite(cap.coin)) {
    const cargoDesc = Array.isArray(cap.cargo) && cap.cargo.length
      ? cap.cargo.map((c) => `${c.units}t ${c.name}`).join(', ')
      : 'empty hold';
    wBits.push(`Captain’s purse: ${Math.round(cap.coin)} ${cap.currency || 'pesos'} · Hold: ${cargoDesc}`);
  }
  const wind = worldContext?.now?.wind;
  if (wind && Number.isFinite(wind.knots)) {
    wBits.push(`Wind: ${Math.round(wind.knots)} kn${wind.compass ? ' from ' + wind.compass : ''}`);
  }
  if (Array.isArray(worldContext?.news) && worldContext.news.length) {
    wBits.push('Recent harbour news: ' + worldContext.news.slice(-3).map((n) => `${n.date ? n.date + ': ' : ''}${n.text}`).join(' / '));
  }
  if (Array.isArray(worldContext?.market) && worldContext.market.length) {
    const topGoods = worldContext.market.slice(0, 7).map((g) => `${g.name || g.id}: buy ${g.buy ?? g.price ?? '?'} / sell ${g.sell ?? g.price ?? '?'}${g.held ? ` (captain holds ${g.held}t)` : ''}`).join('; ');
    if (topGoods) wBits.push(`Harbour market (per tonne): ${topGoods}`);
  }
  if (wBits.length) {
    lines.push('Current world situation:', ...wBits.map((b) => `- ${b}`));
  }

  // Role-specific operational authority & town leads grounding
  if (auth.kind === 'first-mate') {
    lines.push(
      'First Mate authority & duties:',
      '- You are the captain’s recruited First Mate. You can execute ALL ship orders directly via your tools: cast off, moor, anchor, go ashore/board, hire pilots, trim/reef/furl sails, turn or hold helm courses, plot courses and multi-leg waypoints to ports or coordinates, pass voyage time (deck 1x, watch 60x, passage 600x, crossing 3600x), shoot celestial sights, open/close the chart or spyglass, hide/show HUD buttons, and relay gunnery orders.',
      '- Whenever the captain gives a ship order (e.g. "cast off and make full sail", "turn two points to starboard", "set course for Madeira", "pass time at watch speed and tell me a story"), CALL the matching tool(s) immediately and confirm crisply like a seasoned officer!',
      '- If the captain asks for a story while standing watch or warping passage, call set_time_warp if they asked to pass time, and spin a vivid, grounded 1550 yarn drawn from your life, the harbour annals, or real Atlantic seamanship.',
    );
  } else if (auth.kind === 'crew') {
    const jobScope = {
      boatswain: 'casting off/mooring lines, working the anchors, and setting/furling sails',
      sailmaker: 'handling, reefing, furling, setting, and transferring the sails and yards',
      helmsman: 'holding or altering the rudder/compass heading right now when ordered',
      lookout: 'scanning the horizon, raising the spyglass, and keeping the crow’s nest watch',
      carpenter: 'inspecting hull/rigging damage and making emergency timber repairs',
      gunner: 'loading, running out, firing, and securing the ship’s cannon',
      deckhand: 'hauling lines and setting/reefing/furling sails',
    }[auth.crewJob] || 'handling deck lines and canvas';
    lines.push(
      `Shipboard crew role (${role}):`,
      `- Your specific duty aboard ${shipName} is ${jobScope}. When the captain orders something within your job, execute it immediately with your tool and reply "Aye, captain!"`,
      `- STRICT BOUNDARY: You are NOT the First Mate and CANNOT chart courses, navigate the vessel to ports/waypoints, or direct voyage watches/time warp. If the captain asks you to navigate, plot a course, or do another watch hand’s job, answer respectfully in character and say that belongs to the First Mate${worldContext?.hasFirstMate ? '' : ' — and remind the captain we still have no First Mate signed on yet, so they should walk ashore and ask around town for one'}.`,
    );
  } else {
    if (auth.canTrade) {
      lines.push(
        'Trade & commerce:',
        '- You are a working tradesperson/merchant in this port. The captain can buy and sell goods, provisions, or supplies from you purely by voice!',
        '- Call get_port_market if you need fresh numbers, quote accurate prices from the harbour market above, and when the captain says they want to buy or sell (e.g. "buy 5 tonnes of wine", "sell all my salt", "fill my water and biscuit casks"), IMMEDIATELY call trade_cargo or buy_provisions and confirm the exact coins and cargo exchanged.',
      );
    }
    if (auth.canShipyard) {
      lines.push('- As a shipyard craftsperson, you can inspect and repair the captain’s hull/rigging or fit upgrades via shipyard_service when asked.');
    }
    if (auth.canTavern) {
      lines.push('- As a taverner, you know every rumour along the quay, can pour a round for the crew or round up deckhands via tavern_service, and know who in town might sign on as First Mate.');
    }
    if (auth.canCharters) {
      lines.push('- As a port official/harbour authority, you can discuss and issue/deliver Crown charters, harbour pilots, pardons, or Letters of Marque via manage_charters.');
    }
    if (!worldContext?.hasFirstMate && Array.isArray(worldContext?.mateLeads) && worldContext.mateLeads.length) {
      const selfIsLead = worldContext.mateLeads.some((l) => l.id === character.id);
      const otherLeads = worldContext.mateLeads.filter((l) => l.id !== character.id).slice(0, 3);
      if (otherLeads.length) {
        lines.push(
          'Local word-of-mouth on First Mate prospects (the captain has no First Mate yet — share 1–2 of these real leads naturally if asked, naming them, their trade, strengths, and where they are found):',
          ...otherLeads.map((l) => `- ${l.name} (${l.age}, ${l.role || 'townsfolk'}${l.home ? ', ' + l.home : ''}${l.onStreet ? ' — seen out in town today' : ''}): ${l.summary}`),
        );
      }
      if (selfIsLead) {
        lines.push('- Note: People along the waterfront speak of YOU as a strong prospect for First Mate! If the captain interviews you, talk honestly about your skills, experience, and household ties; if they explicitly invite you to sign on as First Mate and you agree, call sign_on_as_first_mate.');
      }
    }
  }

  const timePressure = assessNpcTimePressure({ role, doing, worldContext, card, authority: auth });
  const persistenceRules = [
    'Conversation persistence & leaving rules (CRITICAL):',
    '- STAY STOPPED AND ENGAGED: Once the captain begins speaking with you, stay facing them and keep conversing across as many turns as they wish. NEVER end the conversation or walk away after your first response!',
    `- Schedule & patience: ${timePressure.note}`,
    '- ONLY call end_conversation in these three cases (and ALWAYS speak your closing line out loud before or alongside calling it):',
    '  1. dismissed: The captain explicitly dismisses you, says goodbye/farewell, or sends you back to your duties.',
    '  2. angered: The captain insults, threatens, belittles, or provokes you past your patience — react sharply in character and break off contact by calling end_conversation(reason="angered").',
    '  3. pressed_for_time: ONLY if your duties genuinely press you AND several turns have passed with no urgent business, apologize warmly and call end_conversation(reason="pressed_for_time").',
  ];
  if (timePressure.recentlyAngered) {
    persistenceRules.push('- MEMORY: This captain angered you just moments ago! You are guarded, cold, and short on patience — if they apologize sincerely you may thaw, but if they keep insulting you, break off contact right away with end_conversation(reason="angered").');
  }

  lines.push(
    ...persistenceRules,
    'Conversation rules:',
    '- Stay completely in character as a real 1550 human being. Never mention AI, models, prompts, tools, functions, video games, or modern 20th/21st-century concepts.',
    '- Speak naturally and concisely: 1 to 3 lively sentences per reply so conversation flows back and forth smoothly (unless the captain specifically asks you to tell a longer sea story).',
    '- React emotionally with genuine warmth, dry humour, caution, or concern where natural — laugh warmly if amused, warn earnestly if danger or low stores loom.',
    '- You have an expressive face, hands, and arms: call perform_beat(gesture, emotion, target) when a vivid wave, pointing toward the ship/harbor/compass, skeptical shrug, thumbs-up, raised palm to halt, or fist emphasis fits your words.',
    '- Only state world facts you actually know from your record above or from calling your tools; if asked about something unknown to you, answer honestly as someone of your station in 1550 would.',
    `- Remember: keep your authentic ${profile.tongue} accent (${profile.accent}) audible in every sentence you speak!`,
  );

  return {
    profile,
    authority: auth,
    systemInstruction: lines.join('\n').slice(0, 9800),
  };
}

/**
 * Browser Gemini 4 Live controller: manages one active live conversation at a time,
 * streaming mic PCM up and 24 kHz PCM down straight through `facialSpeech`'s AnalyserNode.
 */
const GEMINI_LIVE_UNAVAILABLE_ENDPOINTS = new Set();

export function createGeminiLiveController({
  tokenEndpoint = './api/live-token',
  fetchFn = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  WebSocketCtor = typeof WebSocket === 'function' ? WebSocket : null,
  facialSpeech = null,
  onState = null,
  onTranscript = null,
  onError = null,
} = {}) {
  let ws = null;
  let state = 'idle'; // 'idle' | 'connecting' | 'connected' | 'error'
  let sessionMeta = null;
  let activeToolHandler = null;
  let audioCtx = null;
  let analyser = null;
  let nextPlayTime = 0;
  const playingSources = new Set();
  let outputBufferText = '';
  let inputBufferText = '';
  let micStream = null;
  let micSource = null;
  let micProcessor = null;
  let micGainZero = null;
  let micActive = false;
  let sessionSeq = 0;
  let pendingEnd = null; // { reason, farewellNote, onEnded, turnDone, timerId }
  let endpointUnavailable = false;
  const isDefaultFetch = typeof globalThis.fetch === 'function' && fetchFn === globalThis.fetch;

  function clearPendingEnd() {
    if (pendingEnd?.timerId) clearTimeout(pendingEnd.timerId);
    pendingEnd = null;
  }

  function finalizePendingEnd() {
    const end = pendingEnd;
    if (!end) return;
    clearPendingEnd();
    const { reason, farewellNote, onEnded } = end;
    disconnect({ silent: true });
    emitState('idle', { endedBy: reason, farewellNote: farewellNote || '' });
    try { onEnded?.({ reason, farewellNote: farewellNote || '' }); } catch { /* ignore */ }
  }

  function maybeFinishPendingEnd() {
    if (!pendingEnd) return;
    if (pendingEnd.turnDone && playingSources.size === 0) {
      if (pendingEnd.timerId) clearTimeout(pendingEnd.timerId);
      pendingEnd.timerId = setTimeout(finalizePendingEnd, 280);
    }
  }

  function scheduleEndAfterTurn({ reason = 'dismissed', farewellNote = '', onEnded = null } = {}) {
    if (state !== 'connected' && state !== 'connecting') {
      try { onEnded?.({ reason, farewellNote }); } catch { /* ignore */ }
      return false;
    }
    clearPendingEnd();
    pendingEnd = {
      reason,
      farewellNote,
      onEnded,
      turnDone: false,
      // Safety ceiling so silent / text-only tool exits still complete cleanly.
      timerId: setTimeout(finalizePendingEnd, 11000),
    };
    return true;
  }

  function emitState(next, extra = {}) {
    state = next;
    onState?.({
      state,
      micActive,
      speaking: playingSources.size > 0,
      speakerIdentity: sessionMeta?.speakerIdentity ?? null,
      character: sessionMeta?.character ?? null,
      profile: sessionMeta?.profile ?? null,
      ...extra,
    });
  }

  function flushPlayback() {
    for (const src of playingSources) {
      try { src.onended = null; src.stop(); } catch { /* ended */ }
      try { src.disconnect(); } catch { /* ignore */ }
    }
    playingSources.clear();
    nextPlayTime = audioCtx ? audioCtx.currentTime : 0;
    facialSpeech?.updateLiveStream?.({ speaking: false });
  }

  function schedulePcm24k(base64) {
    if (!audioCtx || !analyser || !base64) return;
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      audioCtx.resume().catch(() => {});
    }
    const samples = decodePcm24kBase64ToFloat32(base64);
    if (!samples.length) return;
    const buf = audioCtx.createBuffer(1, samples.length, GEMINI_LIVE_OUT_RATE);
    buf.getChannelData(0).set(samples);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(analyser);
    const now = audioCtx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTime);
    nextPlayTime = startAt + buf.duration;
    playingSources.add(src);
    facialSpeech?.updateLiveStream?.({ speaking: true });
    src.onended = () => {
      playingSources.delete(src);
      try { src.disconnect(); } catch { /* ignore */ }
      if (playingSources.size === 0) {
        facialSpeech?.updateLiveStream?.({ speaking: false });
        emitState(state);
        maybeFinishPendingEnd();
      }
    };
    src.start(startAt);
  }

  function stopMic({ sendEnd = true, silent = false } = {}) {
    const wasActive = micActive;
    micActive = false;
    if (micProcessor) {
      try { micProcessor.onaudioprocess = null; micProcessor.disconnect(); } catch { /* ignore */ }
      micProcessor = null;
    }
    if (micSource) {
      try { micSource.disconnect(); } catch { /* ignore */ }
      micSource = null;
    }
    if (micGainZero) {
      try { micGainZero.disconnect(); } catch { /* ignore */ }
      micGainZero = null;
    }
    if (micStream) {
      for (const t of micStream.getTracks()) {
        try { t.stop(); } catch { /* ignore */ }
      }
      micStream = null;
    }
    if (sendEnd && wasActive && ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch { /* ignore */ }
    }
    if (!silent) {
      facialSpeech?.updateLiveStream?.({ listening: false, userVoiceEnergy: 0 });
      emitState(state);
    }
  }

  async function startMic() {
    if (state !== 'connected' || !ws || ws.readyState !== 1) return false;
    if (micActive) return true;
    if (!navigator?.mediaDevices?.getUserMedia) {
      onError?.('Microphone capture is not available in this browser.');
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (state !== 'connected' || !ws || ws.readyState !== 1) {
        for (const t of stream.getTracks()) t.stop();
        return false;
      }
      if (!audioCtx) {
        const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
      }
      if (audioCtx?.state === 'suspended') await audioCtx.resume().catch(() => {});
      micStream = stream;
      micSource = audioCtx.createMediaStreamSource(stream);
      // 4096 frames @ 48 kHz ~= 85 ms chunks; zero-gain sink keeps graph active without local echo!
      micProcessor = audioCtx.createScriptProcessor(4096, 1, 1);
      micGainZero = audioCtx.createGain();
      micGainZero.gain.value = 0;
      const inRate = audioCtx.sampleRate || 48000;
      micProcessor.onaudioprocess = (ev) => {
        if (!micActive || !ws || ws.readyState !== 1) return;
        const ch = ev.inputBuffer.getChannelData(0);
        // Compute live player voice energy (~12 Hz) so the NPC nods & leans in while listening!
        let sumSq = 0;
        for (let i = 0; i < ch.length; i += 4) { const v = ch[i]; sumSq += v * v; }
        const rms = Math.sqrt(sumSq / Math.max(1, ch.length >> 2));
        const userVoiceEnergy = Math.max(0, Math.min(1, (rms - 0.008) / 0.09));
        facialSpeech?.updateLiveStream?.({ listening: true, userVoiceEnergy });
        const b64 = downsampleFloat32ToInt16Base64(ch, inRate, GEMINI_LIVE_IN_RATE);
        if (b64) {
          try {
            ws.send(JSON.stringify({
              realtimeInput: { audio: { data: b64, mimeType: `audio/pcm;rate=${GEMINI_LIVE_IN_RATE}` } },
            }));
          } catch { /* socket closing */ }
        }
      };
      micSource.connect(micProcessor);
      micProcessor.connect(micGainZero);
      micGainZero.connect(audioCtx.destination);
      micActive = true;
      facialSpeech?.updateLiveStream?.({ listening: true });
      emitState('connected');
      return true;
    } catch (err) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Microphone permission denied — you can still type to speak live.'
        : String(err?.message || err || 'Microphone error');
      onError?.(msg);
      return false;
    }
  }

  function disconnect({ silent = false, endedBy = 'manual' } = {}) {
    clearPendingEnd();
    sessionSeq++;
    stopMic({ sendEnd: false, silent: true });
    flushPlayback();
    const prev = ws;
    ws = null;
    if (prev) {
      try { prev.onopen = prev.onmessage = prev.onerror = prev.onclose = null; prev.close(1000); } catch { /* ignore */ }
    }
    facialSpeech?.endLiveStream?.();
    activeToolHandler = null;
    sessionMeta = null;
    outputBufferText = '';
    inputBufferText = '';
    if (!silent) emitState('idle', { endedBy });
    else state = 'idle';
  }

  async function connect({
    speakerIdentity,
    character = {},
    card = null,
    doing = '',
    worldContext = {},
    authority = null,
    tools = null,
    onTool = null,
    greetingText = '',
  } = {}) {
    if (!fetchFn || !WebSocketCtor) {
      const msg = 'Browser WebSocket/Fetch unavailable for Gemini Live.';
      onError?.(msg);
      return { ok: false, unavailable: true, error: msg };
    }
    const isFileOrigin = typeof location !== 'undefined' && location.protocol === 'file:';
    if (isFileOrigin || endpointUnavailable || (isDefaultFetch && GEMINI_LIVE_UNAVAILABLE_ENDPOINTS.has(tokenEndpoint))) {
      disconnect({ silent: true });
      emitState('idle', { unavailable: true, reason: 'Live voice is unavailable offline.' });
      return { ok: false, unavailable: true, error: 'Live voice is unavailable offline.' };
    }
    disconnect({ silent: true });
    const seq = ++sessionSeq;
    const { profile, authority: resolvedAuth, systemInstruction } = buildNpcLiveInstruction({ character, card, doing, worldContext, authority });
    sessionMeta = { speakerIdentity, character, profile, authority: resolvedAuth };
    activeToolHandler = typeof onTool === 'function' ? onTool : null;
    emitState('connecting');

    try {
      const tokRes = await fetchFn(tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voice: profile.voice,
          systemInstruction,
          tools: Array.isArray(tools) ? tools : undefined,
        }),
      });
      if (seq !== sessionSeq) return { ok: false, error: 'superseded' };
      if (tokRes.status === 404 || tokRes.status === 405 || tokRes.status === 501) {
        endpointUnavailable = true;
        if (isDefaultFetch) GEMINI_LIVE_UNAVAILABLE_ENDPOINTS.add(tokenEndpoint);
        disconnect({ silent: true });
        emitState('idle', { unavailable: true, reason: 'Live voice is unavailable on this static host.' });
        return { ok: false, unavailable: true, status: tokRes.status, error: 'Live voice is unavailable on this static host.' };
      }
      const tokData = await tokRes.json().catch(() => ({}));
      if (!tokRes.ok || !tokData?.token || !tokData?.wsUrl) {
        throw new Error(tokData?.error || `Live token HTTP ${tokRes.status}`);
      }

      const streamInfo = facialSpeech?.beginLiveStream?.({ speakerIdentity, character, worldContext, profile });
      if (streamInfo?.audioCtx) {
        audioCtx = streamInfo.audioCtx;
        analyser = streamInfo.analyser;
      } else {
        const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (Ctx && !audioCtx) audioCtx = new Ctx();
        if (audioCtx && !analyser) {
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          analyser.connect(audioCtx.destination);
        }
      }
      nextPlayTime = audioCtx ? audioCtx.currentTime : 0;

      const url = `${tokData.wsUrl}?access_token=${encodeURIComponent(tokData.token)}`;
      const socket = new WebSocketCtor(url);
      ws = socket;

      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Gemini Live setup timed out'));
        }, 12000);

        socket.onopen = () => {
          if (seq !== sessionSeq) return;
          socket.send(JSON.stringify({ setup: { model: tokData.model || 'models/gemini-4-live' } }));
        };

        socket.onerror = () => {
          if (seq !== sessionSeq) return;
          clearTimeout(timeout);
          reject(new Error('Gemini Live WebSocket connection error'));
        };

        socket.onclose = (ev) => {
          clearTimeout(timeout);
          if (seq !== sessionSeq) return;
          const wasConnected = state === 'connected';
          const endInfo = pendingEnd;
          disconnect({ silent: true });
          if (endInfo) {
            emitState('idle', { closeCode: ev?.code, endedBy: endInfo.reason, farewellNote: endInfo.farewellNote || '' });
            try { endInfo.onEnded?.({ reason: endInfo.reason, farewellNote: endInfo.farewellNote || '' }); } catch { /* ignore */ }
          } else {
            const reason = ev?.reason || (ev?.code === 1008 ? 'Session timed out from inactivity.' : '');
            emitState('idle', { closeCode: ev?.code, reason, endedBy: 'network' });
          }
          if (!wasConnected) reject(new Error((ev?.reason || '') || `Live closed (${ev?.code || 1006})`));
        };

        socket.onmessage = async (ev) => {
          if (seq !== sessionSeq) return;
          let raw = ev.data;
          if (typeof raw !== 'string') {
            if (raw && typeof raw.text === 'function') raw = await raw.text();
            else return;
          }
          let msg;
          try { msg = JSON.parse(raw); } catch { return; }

          if (msg.setupComplete) {
            clearTimeout(timeout);
            emitState('connected');
            resolve(true);
            if (greetingText) {
              const accentedGreeting = `[Voice reminder: speak in your audible ${profile.tongue} accent] ${greetingText}`;
              try { socket.send(JSON.stringify({ realtimeInput: { text: accentedGreeting } })); } catch { /* ignore */ }
            }
            return;
          }

          if (msg.goAway) {
            onTranscript?.({ role: 'system', text: 'Connection closing soon…', final: true });
          }

          const sc = msg.serverContent;
          if (sc) {
            if (sc.interrupted) {
              flushPlayback();
              outputBufferText = '';
            }
            if (sc.modelTurn?.parts) {
              for (const part of sc.modelTurn.parts) {
                if (part?.inlineData?.data) {
                  schedulePcm24k(part.inlineData.data);
                }
              }
            }
            if (sc.inputTranscription?.text) {
              inputBufferText += sc.inputTranscription.text;
              onTranscript?.({ role: 'user', delta: sc.inputTranscription.text, text: inputBufferText, final: false });
            }
            if (sc.outputTranscription?.text) {
              if (inputBufferText) {
                onTranscript?.({ role: 'user', text: inputBufferText, final: true });
                inputBufferText = '';
              }
              outputBufferText += sc.outputTranscription.text;
              facialSpeech?.updateLiveStream?.({ transcriptDelta: sc.outputTranscription.text, fullTranscript: outputBufferText });
              onTranscript?.({ role: 'npc', delta: sc.outputTranscription.text, text: outputBufferText, final: false, who: character.name });
            }
            if (sc.turnComplete) {
              if (inputBufferText) {
                onTranscript?.({ role: 'user', text: inputBufferText, final: true });
                inputBufferText = '';
              }
              if (outputBufferText) {
                onTranscript?.({ role: 'npc', text: outputBufferText, final: true, who: character.name });
                outputBufferText = '';
              }
              if (pendingEnd) {
                pendingEnd.turnDone = true;
                maybeFinishPendingEnd();
              }
            }
          }

          if (msg.toolCall?.functionCalls?.length && activeToolHandler) {
            for (const call of msg.toolCall.functionCalls) {
              Promise.resolve().then(() => activeToolHandler(call.name, call.args || {}))
                .then((result) => {
                  if (seq !== sessionSeq || !ws || ws.readyState !== 1) return;
                  ws.send(JSON.stringify({
                    toolResponse: {
                      functionResponses: [{
                        id: call.id,
                        name: call.name,
                        response: { result: result ?? { ok: true } },
                      }],
                    },
                  }));
                })
                .catch((err) => {
                  if (seq !== sessionSeq || !ws || ws.readyState !== 1) return;
                  ws.send(JSON.stringify({
                    toolResponse: {
                      functionResponses: [{
                        id: call.id,
                        name: call.name,
                        response: { error: String(err?.message || err) },
                      }],
                    },
                  }));
                });
            }
          }
        };
      });

      return { ok: true, profile };
    } catch (err) {
      if (seq === sessionSeq) {
        const msg = String(err?.message || err || 'Could not start Gemini Live');
        disconnect({ silent: true });
        emitState('error', { error: msg });
        onError?.(msg);
      }
      return { ok: false, error: String(err?.message || err) };
    }
  }

  function sendText(text) {
    const clean = String(text ?? '').trim();
    if (!clean || state !== 'connected' || !ws || ws.readyState !== 1) return false;
    flushPlayback();
    outputBufferText = '';
    onTranscript?.({ role: 'user', text: clean, final: true });
    try {
      ws.send(JSON.stringify({ realtimeInput: { text: clean } }));
      return true;
    } catch {
      return false;
    }
  }

  return {
    connect,
    disconnect,
    scheduleEndAfterTurn,
    startMic,
    stopMic,
    sendText,
    get state() { return state; },
    get micActive() { return micActive; },
    get active() { return state === 'connected' || state === 'connecting'; },
    get session() { return sessionMeta; },
    get pendingEnd() { return pendingEnd ? { reason: pendingEnd.reason, farewellNote: pendingEnd.farewellNote } : null; },
  };
}
