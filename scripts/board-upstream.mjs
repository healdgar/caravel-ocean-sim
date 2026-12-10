// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Changes to Castle and Commons' simulation itself, to be copied back into that game so both games run one simulation.
// Each entry is a passage of its program (assets/board/game.js, as taken) and what it becomes, applied after the fitting
// in scripts/board-tuning.mjs and checked the same way. Every replacement is written as that game's own code: generic,
// driven by its own tables, and reading nothing of this game (no FURLONG_OPTIONS, no ground or bake of ours), so the
// passage can be pasted into its index.html as it stands.
//
// A change here must leave that game's random streams as they were wherever it is not in play: a seed makes the realm
// it made before, and a board founded in a tongue that was already there is founded as it was.
//
// Two kinds so far:
//   fixes   faults in the simulation, found while living its realms out here
//   tongues Portuguese and Dutch, each entered wherever the program lists its tongues. They are spoken only where a
//           real map's region speaks them (REALMAPS, built by that game's tools/realmap.py, or a host's own map); a
//           realm made up from a seed is never drawn in them, nor are its sell-swords (CULT_DRAWN).
//
// Three more go back with these, each kept in a table of its own since each is a whole people's custom or map layer, not a fix:
//   native   the peoples of the Americas and their ways (scripts/board-native.mjs)
//   colonial the towns the crowns planted overseas (scripts/board-colonial.mjs), changing the simulation so:
//            - a real map may name the manner a tongue's towns on it were planted by (REALMAP.manners), its colony's
//              year (REALMAP.founded) and how settled its country was (REALMAP.settled); none named, nothing changes
//            - settlementOrigin: a planted town's founding is its colony's year (its seat) or some years on, drawn
//              from a stream of its own, with its manner for its layout (MANNERS: traza, ladeira)
//            - the founding of the realm founds only REALMAP.settled of the towns and villages it would
//            - layoutSettlement: a planted town is laid out in one stroke by plantTown (its plaza or largo, its
//              lattice of streets, its church; a ladeira town's upper and lower towns and the ladeiras between); it
//              has no castle on the hill, no burgage rows where its manner has none, no new town planted beside it,
//              no market charter's history, and its quay does not tell its founding; its lots are
//              taken nearest its plaza or largo first
//   forts    the works a real map records (scripts/board-forts.mjs), changing the simulation so:
//            - ARCH has two kinds more, fort and battery (a watchtower is its own tower), never pulled down for a
//              street, a wall or a plan
//            - a real map may list its coast's works (REALMAP.works: kind, name, u, v, w, d, from, until, role, side);
//              none listed, nothing changes
//            - generateWorld: before the towns are laid, each work standing in the realm's year is set on the nearest
//              dry ground to its record, turned to the nearest water (open water before a creek no farther off; a
//              battery, and a work the record set back, brought down to the water's edge) and given to the nearest
//              place (worksSite)
//            - layoutSettlement: no street or house on a work's ground (buildable); a citadel is where the place's
//              castle on the hill stands; a place's works are stood as its buildings once its streets are laid
//              (worksStand); its wall goes round them
//
// Staged upstream copy-back queue (BOARD_UPSTREAM_PENDING):
//   `BOARD_UPSTREAM` holds the passages currently applied to `assets/board/game.js` (as recorded in
//   `assets/board/SOURCE.json`), whose SHA-256 is pinned inside all pre-baked `assets/boards/*.world` saves.
//   `BOARD_UPSTREAM_PENDING` holds subsequent generic simulation improvements written in Castle and Commons' own
//   code and verified offline against both the untuned source and `assets/board/game.js` by
//   `scripts/vendor-castle-and-commons.mjs --check` and `tests/board-model.test.mjs`. `assets/board/game.js` does
//   NOT run them: until the next `--retune` and full board rebake promotes them into `BOARD_UPSTREAM`, the model runs
//   the copies `assets/board/runtime.js` keeps (BOARD_STAGED), each the staged text itself, character for character,
//   between `//<<pending:<id>` and `//>>pending:<id>`, and yielding the day the program has its own. There is one text:
//       node scripts/board-upstream.mjs --check
//   fails if a passage and its copy differ, if a passage holds text its copy does not (unless it says why in
//   `unmirrored`), or if a copy has no passage (verifyPendingRuntimeMirror below).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BOARD_UPSTREAM = Object.freeze([
  // Fixes.
  {
    why: 'The search for who holds what ground kept its costs in single precision and compared them in double, so two ways of the same cost queued a cell twice, and on even ground that compounds without end. Kept in double.',
    find: 'const N=GRID*GRID,cost=new Float32Array(N).fill(Infinity),dom=new Int16Array(N).fill(-1),heap=[];',
    replace: 'const N=GRID*GRID,cost=new Float64Array(N).fill(Infinity),dom=new Int16Array(N).fill(-1),heap=[];',
  },
  // (EQUIPMENT_ROUND passages superseded in furlong-kingdom-annals 24434fc by GPU_SIM.getTradeCounts + TECH_EQUIP_BATCH.)
  {
    why: 'A place with a lord\'s estate could not be read: its card asked for a helper only its caller has. It is given its own, as the caller makes it.',
    find: "function estateDetailsHTML(s){let out='';",
    replace: "function estateDetailsHTML(s){const row=(k,v)=>`<div class=\"row${String(v).replace(/<[^>]*>/g,'').length>26?' long':''}\"><span>${k}</span><b>${v}</b></div>`;let out='';",
  },
  {
    why: 'A household that leaves to break new ground took with it a man who was away with a host: he was sent on the road to the new village and stood on its roll while still on the host\'s. When he fell he was laid to rest but stayed on that roll, a dead man without skills, and the month\'s count of the herdsmen failed on him (AD 852 of a lived Lisbon). A man who is away stays with his host; his home is now where his household went.',
    find: "for(const p of mem){const i=s.folk.indexOf(p);if(i>=0)removeAt(s,i);journey(p,si,di,'migrant');",
    replace: "for(const p of mem){const i=s.folk.indexOf(p);if(i<0){if(p.home===si)p.home=di;continue;}removeAt(s,i);journey(p,si,di,'migrant');",
  },
  {
    why: 'And whoever of a host falls is struck off any roll of the living he stands on, by whatever road he came to be on two.',
    find: "a.men.splice(a.men.indexOf(p),1);dropPerson(p,`Fell fighting with ${a.name}`);",
    replace: "a.men.splice(a.men.indexOf(p),1);{const hs=W.settlements[p.si],fi=hs&&hs.folk?hs.folk.indexOf(p):-1;if(fi>=0)removeAt(hs,fi);}dropPerson(p,`Fell fighting with ${a.name}`);",
  },
  {
    why: 'A daughter village founded in tickLand (such as Torre de Pedro on day 9045) enters tickEconomy the same day before its household pantries are opened; opening ownership after made() swept that day\'s fresh harvest into held pantries and left shareOutput unbacked.',
    find: 'storageInit(s);const phaseK=commodityActive(s)?s.storage:undefined;',
    replace: 'storageInit(s);initOwnership(s);const phaseK=commodityActive(s)?s.storage:undefined;',
  },
  {
    why: 'And opening a settlement\'s pantry never claims grain or fish already booked in _made as pending daily output.',
    find: "for(const g of ['grain','fish'])giveFood(s,g,old?old[g]||0:Math.min(s.stores[g]||0,s.pop*NEED[g]*30));",
    replace: "for(const g of ['grain','fish'])giveFood(s,g,old?old[g]||0:Math.min(Math.max(0,(s.stores[g]||0)-(s._made?.[g]||0)),s.pop*NEED[g]*30));",
  },
  {
    why: 'Lordly estates looked for river dam sites in W.rivers, which does not exist; the river reaches live in W.rivStrips as abbeyPondPlan reads them.',
    find: 'for(const r of W.rivers||[])',
    replace: 'for(const r of (W.rivStrips||[]).filter(q=>!q.canal))',
  },
  {
    why: 'An extinct household estate (A.household with A.head === null) still reaches creditKeep and royalBudget before creditLive screens it out; an estate with no living head has zero monthly subsistence keep.',
    find: 'function courtKeep(s,p){const A=householdAccount(p),h=A?.head||p,home=W.settlements[h.si]||s;let n=0;for(const q of A?.members||[p])if(!q.dead)n++;return Math.max(1,n)*foodYr()/12+rentDue(home,h)/12;}',
    replace: 'function courtKeep(s,p){const A=householdAccount(p),h=A?.head||p;if(!h||h.gn===undefined)return 0;const home=W.settlements[h.si]||s;let n=0;for(const q of A?.members||[h])if(q&&!q.dead)n++;return Math.max(1,n)*foodYr()/12+rentDue(home,h)/12;}',
  },
  // Tongues. The program speaks Castilian for all Iberia and has no tongue for the Low Countries. Portuguese and Dutch
  // are each a tongue as it keeps one: names of people and places, signs, institutions, houses, customs and a colour.
  {
    why: 'The tongues themselves: their people\'s names, the patterns of their places, their houses, saints, inns and trades. drawn:false keeps them out of the lots a made-up realm is drawn by.',
    find: "warehouse:['Almacén {N} e Hijos','La Alhóndiga']}}\n};",
    replace: String.raw`warehouse:['Almacén {N} e Hijos','La Alhóndiga']}},
  // drawn:false: spoken where a real map's region speaks it, never drawn by lot for a made-up realm (CULT_DRAWN), so a seed makes the realm it made before
  portuguese:{name:'Portuguese',adj:'Portuguese',drawn:false,
    m:['Afonso','Sancho','Dinis','Pedro','Fernão','João','Duarte','Henrique','Nuno','Gonçalo','Egas','Vasco','Álvaro','Martim','Lourenço','Rodrigo','Estêvão','Soeiro'],
    f:['Urraca','Mafalda','Teresa','Beatriz','Isabel','Leonor','Constança','Inês','Filipa','Brites','Guiomar','Branca','Sancha','Violante','Mécia'],
    roots:['Rosa','Alva','Branca','Ouro','Sol','Lua','Real','Touro','Águia','Lobo','Azinha','Olmo','Penha','Ruiva','Verde','Cruz','Moura','Ferro','Pinho','Sobro'],
    site:{ford:['Vau de *','Vau*'],bridge:['Ponte *','Ponte de *'],hill:['Monte*','Outeiro *'],castle:['Castelo de *','Torre de *','Alcáçova de *'],harbor:['Porto *'],mouth:['Foz de *'],
      wood:['Mata *','Souto *'],clearing:['Rossio *'],field:['Campo*','Chã de *'],farm:['Vila*','Quinta de *','Casal de *'],marsh:['Paul de *'],mine:['Minas de *'],fish:['Praia de *','Póvoa de *'],dam:['Açude de *'],
      valley:['Val*','Vale de *'],river:['Rio *'],realm:['*ia','*al']},
    neu:['Vila Nova de *','*nova','* de Cima'],
    house:(p,r)=>r()<0.5?'House de '+p:'House '+r1(r,['de Meneses','da Cunha','de Sousa','de Castro','Pereira','Coutinho','de Melo','de Almeida','da Silva','de Noronha']),
    castle:(p,r)=>r1(r,['Castelo de ','Paço de '])+p,
    saints:['Pedro','Paulo','Miguel','Estêvão','Nicolau','João','Jorge','Martinho','Lourenço','Tiago','Vicente','Bartolomeu','Antão'],
    church:(S,p,cath)=>{const T=(/^[AEIOUÁÉÍÓÚ]/.test(S)?'Santo ':'São ')+S;return cath?(S.length%2?'Sé de Santa Maria':'Sé de '+T):'Igreja de '+T;},
    inns:['Estalagem do Galo','Taberna do Sol','Venda da Lua','Estalagem da Cruz','Albergaria do Leão','Venda do Touro','Taberna dos Almocreves','Estalagem da Estrela'],
    trade:{shop:['Loja de {N}','A Balança de Ouro'],bakery:['Forno de {N}','O Pão de Ouro'],smithy:['Ferraria de {N}','A Bigorna'],tannery:['Pelames de {N}'],warehouse:['Armazém de {N} e Filhos','O Celeiro']}},
  dutch:{name:'Dutch',adj:'Netherlandish',drawn:false,
    m:['Willem','Floris','Dirk','Jan','Pieter','Gerrit','Arnoud','Hendrik','Jacob','Claes','Adriaen','Cornelis','Gijsbrecht','Reinoud','Wouter','Frans','Joost','Lodewijk'],
    f:['Aleid','Ada','Machteld','Geertruid','Margriet','Beatrijs','Katharina','Jacoba','Maria','Aleydis','Hadewych','Neeltje','Grietje','Agniet','Sophia'],
    roots:['Eik','Linde','Wilg','Berk','Els','Hazel','Ram','Haas','Vos','Zand','Riet','Mol','Ooster','Wester','Noord','Zuid','Lange','Hoog','Diep','Swart'],
    site:{ford:['*drecht','*voorde'],bridge:['*brugge','*brug'],hill:['*berg','*heuvel'],castle:['*burg','Slot *','Huis te *'],harbor:['*haven'],mouth:['*muiden','*mude'],
      wood:['*wold','*hout','*bos'],clearing:['*rode','*lo'],field:['*veld','*akker'],farm:['*hoeve','*heim','*wijk'],marsh:['*veen','*broek'],mine:['*steen','*groeve'],fish:['*wijk','*zijl'],dam:['*dam'],
      valley:['*dal'],river:['*a','*beek'],realm:['*land','*mark']},
    neu:['Nieuw-*','Nieuw*','* Buiten'],
    house:(p,r)=>r()<0.5?'House van '+p:'House '+r1(r,['van Egmond','van Brederode','van Wassenaer','van Arkel','van Borselen','van Heemskerk','van der Does','van Duivenvoorde','van Polanen']),
    castle:(p,r)=>r1(r,['Slot ','Huis te ','Kasteel '])+p,
    saints:['Pieter','Jan','Nicolaas','Maarten','Joris','Laurens','Bavo','Servaas','Willibrord','Jacob','Stephanus','Lebuinus'],
    church:(S,p,cath)=>{const T='Sint-'+S+(/[aeiosu]$/.test(S)?'':'s');return cath?(S.length%2?'Onze-Lieve-Vrouwekerk':T+'kathedraal'):T+'kerk';},
    inns:['Het Wapen van Holland','De Gouden Leeuw','Het Witte Paard','De Drie Haringen','Het Hert','De Zwaan','De Roskam','Het Schip'],
    trade:{shop:['Winkel van {N}','De Gulden Schaal'],bakery:['Bakkerij van {N}','De Gouden Krakeling'],smithy:['Smidse van {N}','Het Aambeeld'],tannery:['Looierij van {N}'],warehouse:['Pakhuis {N} en Zonen','De Waag']}}
};`,
  },
  {
    why: 'Which tongues a realm\'s great houses may speak beside the crown\'s, for a crown of each new tongue; and the tongues a made-up realm is drawn in. The old tongues\' neighbours stay as they were: adding to them would change every realm drawn in one.',
    find: "celtic:['celtic','anglo','norse','french'],iberian:['iberian','french','italian']};",
    replace: "celtic:['celtic','anglo','norse','french'],iberian:['iberian','french','italian'],\n  portuguese:['portuguese','iberian','french','italian'],dutch:['dutch','german','french','anglo','norse']};\n" +
      "const CULT_DRAWN=Object.keys(CULT).filter(k=>CULT[k].drawn!==false); // the tongues a made-up realm, and the sell-swords it hires, are drawn from",
  },
  {
    why: 'A made-up realm\'s crown is drawn from those tongues alone.',
    find: 'const r=nameRng(1),ids=Object.keys(CULT);',
    replace: 'const r=nameRng(1),ids=CULT_DRAWN;',
  },
  {
    why: 'And so are its sell-swords.',
    find: 'if(!a.men)a.men=[];const cs=Object.keys(CULT);',
    replace: 'if(!a.men)a.men=[];const cs=CULT_DRAWN;',
  },
  {
    why: 'Their common folk\'s names: given names, more roots, surnames from trades, places and nicknames, a father\'s name and a home town\'s.',
    find: "origin:t=>/^El /.test(t)?'del '+t.slice(3):/^La /.test(t)?'de la '+t.slice(3):/^Los /.test(t)?'de los '+t.slice(4):'de '+t\n}\n};",
    replace: String.raw`origin:t=>/^El /.test(t)?'del '+t.slice(3):/^La /.test(t)?'de la '+t.slice(3):/^Los /.test(t)?'de los '+t.slice(4):'de '+t
},
portuguese:{
 m:['Afonso','Aires','Álvaro','Antão','Baltasar','Bartolomeu','Belchior','Bento','Brás','Cristóvão','Diogo','Domingos','Duarte','Egas','Estêvão','Fernão','Fradique','Francisco','Garcia','Gaspar','Gil','Gomes','Gonçalo','Guterre','Heitor','Henrique','Jorge','Lançarote','Lopo','Lourenço','Luís','Manuel','Martim','Mem','Mendo','Nuno','Paio','Pêro','Ramiro','Rui','Sancho','Sebastião','Simão','Soeiro','Telo','Tomé','Tristão','Vasco','Vicente'],
 f:['Aldonça','Ana','Antónia','Beatriz','Branca','Briolanja','Brites','Catarina','Clara','Constança','Estefânia','Filipa','Francisca','Genebra','Grácia','Guiomar','Helena','Inês','Isabel','Joana','Leonor','Lianor','Luísa','Madalena','Mafalda','Maior','Margarida','Maria','Marinha','Mécia','Mor','Sancha','Senhorinha','Teresa','Úrsula','Urraca','Violante'],
 roots:['Alto','Bravo','Cabra','Corvo','Fonte','Galo','Covas','Lara','Novo','Urso','Pinho','Prata','Rei','Carvalho','Serra','Trigo','Veiga','Vide','Raposo','Sal','Pereira','Nogueira','Cedro','Mel','Pardo','Faia','Freixo','Sobral'],
 occ:{smith:'Ferreiro',miller:'Moleiro',baker:'Padeiro',tanner:'Surrador',weaver:'Tecelão',dyer:'Tintureiro',carpenter:'Carpinteiro',mason:'Pedreiro',fisher:'Pescador',shepherd:'Pastor',cooper:'Tanoeiro',thatcher:'Colmeiro',potter:'Oleiro',brewer:'Cervejeiro',butcher:'Carniceiro',carter:'Carreteiro',reeve:'Mordomo',tailor:'Alfaiate',cook:'Cozinheiro',hunter:'Caçador',forester:'Monteiro',wheelwright:'Carreiro',fletcher:'Frecheiro',salter:'Salineiro',merchant:'Mercador',miner:'Mineiro',boatman:'Barqueiro',ploughman:'Lavrador',herdsman:'Vaqueiro',bowyer:'Besteiro',glover:'Luveiro',chandler:'Cerieiro',shoemaker:'Sapateiro',roper:'Cordoeiro',spicer:'Especieiro'},
 loc:{wood:['do Mato','Matos','da Mata'],brook:['Ribeiro','do Ribeiro','Ribeiros'],river:['do Rio','Rios','Ribas'],hill:['Outeiro','do Monte','Montes','Cabeço'],ford:['Vau','do Vau','Vaus'],bridge:['Ponte','da Ponte','Pontes'],marsh:['Paul','do Paul','Lagoa'],field:['Campos','do Campo','Chão'],green:['Prado','do Prado','Lameiras'],well:['Poço','do Poço','Fontes'],stone:['Pedra','Penha','Pedrosa'],heath:['Charneca','da Charneca','Gândara'],lane:['Quelha','da Rua','Canada'],church:['Igreja','da Igreja','Ermida'],mill:['Moinhos','do Moinho','Azenha'],moor:['Brejo','do Ermo','Ermo'],shore:['Ribeira','Costa','da Praia'],orchard:['Pomar','do Pomar','Hortas'],grove:['Souto','do Souto','Soutelo']},
 nick:{tall:'Comprido',short:'Baixo',strong:'Forte',bold:'Ousado',kind:'Bom',wise:'Sábio',dark:'Moreno',fair:'Louro',red:'Ruivo',brown:'Pardo',young:'Moço',old:'Velho',quick:'Ligeiro',stout:'Gordo'},
 patr:f=>{const T={Rodrigo:'Rodrigues',Rui:'Rodrigues',Fernão:'Fernandes',Fernando:'Fernandes',Martim:'Martins',Gonçalo:'Gonçalves',Álvaro:'Álvares',Pedro:'Pires',Pêro:'Pires',Diogo:'Dias',Henrique:'Henriques',Lopo:'Lopes',Nuno:'Nunes',Mendo:'Mendes',Mem:'Mendes',Soeiro:'Soares',Vasco:'Vaz',Estêvão:'Esteves',João:'Eanes',Paio:'Pais',Egas:'Viegas',Sancho:'Sanches',Ramiro:'Ramires',Telo:'Teles',Domingos:'Domingues',Simão:'Simões',Antão:'Antunes',Guterre:'Guterres'};return T[f]||f;},
 origin:t=>/^O /.test(t)?'do '+t.slice(2):/^A /.test(t)?'da '+t.slice(2):/^Os /.test(t)?'dos '+t.slice(3):/^As /.test(t)?'das '+t.slice(3):'de '+t
},
dutch:{
 m:['Aert','Adriaen','Albrecht','Arent','Barend','Bartholomeus','Boudewijn','Claes','Coenraad','Cornelis','Diederik','Dirck','Egbert','Evert','Floris','Frans','Frederik','Gerrit','Gijsbert','Govert','Harmen','Hendrick','Herman','Hugo','Huibert','Jacob','Jan','Jeroen','Joost','Joris','Lambert','Laurens','Lucas','Maarten','Meindert','Melchior','Michiel','Otto','Paulus','Pieter','Reinier','Roelof','Rutger','Sander','Simon','Steven','Symen','Teunis','Thijs','Volkert','Willem','Wouter','Ysbrand'],
 f:['Aechte','Aefje','Agniet','Aleid','Alijt','Anna','Baertje','Beatrijs','Brechtje','Catharina','Christina','Cornelia','Dieuwertje','Duifje','Elisabeth','Fijtje','Geertruyd','Grietje','Hadewych','Haesje','Hillegond','Ida','Jacoba','Jannetje','Josina','Kunera','Liedewij','Lijsbeth','Machteld','Margriet','Maritje','Neeltje','Petronella','Sara','Sophia','Trijntje','Weyntje','Wendelmoet'],
 roots:['Alk','Ams','Bre','Del','Dor','Gou','Haar','Hoorn','Kam','Lei','Mep','Naar','Rot','Scho','Vlaar','Zaan','Zwol','Mid','Purm','Wor','Beem','Mon','Ouder','Bun'],
 occ:{smith:'Smit',miller:'Molenaar',baker:'Bakker',tanner:'Looijer',weaver:'Wever',dyer:'Verver',carpenter:'Timmerman',mason:'Metselaar',fisher:'Visser',shepherd:'Schaper',cooper:'Kuiper',thatcher:'Dekker',potter:'Pottebakker',brewer:'Brouwer',butcher:'Vleeshouwer',carter:'Voerman',reeve:'Schout',tailor:'Snijder',cook:'Kok',hunter:'Jager',forester:'Houtvester',wheelwright:'Wagenaar',fletcher:'Pijlmaker',salter:'Zouter',merchant:'Koopman',miner:'Delver',boatman:'Schipper',ploughman:'Bouwman',herdsman:'Herder',bowyer:'Boogmaker',glover:'Handschoenmaker',chandler:'Keersmaker',shoemaker:'Schoenmaker',roper:'Touwslager',spicer:'Kruidenier'},
 loc:{wood:['van den Bosch','Verbosch','Bosman'],brook:['van der Beek','Verbeek','Beekman'],river:['van der Aa','Waterman','van de Stroom'],hill:['van den Berg','Verberg','Heuvelman'],ford:['van der Voort','Vervoort','Voorman'],bridge:['van der Brugge','Verbrugge','Bruggeman'],marsh:['van den Broek','Verbroek','Broekman'],field:['van der Velde','Verveld','Veldman'],green:['van de Weide','Verweij','Weideman'],well:['van der Putte','Verput','Putman'],stone:['van den Steen','Versteeg','Steenman'],heath:['van der Heide','Verheijde','Heideman'],lane:['van der Laan','Verlaan','Laanman'],church:['van der Kerk','Verkerk','Kerkhof'],mill:['van der Molen','Vermolen','Molenkamp'],moor:['van het Veen','Verveen','Veenman'],shore:['van het Strand','Zeeman','Strandman'],orchard:['van den Boomgaard','Bogaert','Boomgaard'],grove:['van den Hout','Verhout','Houtman']},
 nick:{tall:'de Lange',short:'de Korte',strong:'Sterk',bold:'de Stoute',kind:'Goedhart',wise:'de Wijs',dark:'de Zwart',fair:'de Wit',red:'de Roo',brown:'de Bruijn',young:'de Jong',old:'de Oude',quick:'Snel',stout:'de Groot'},
 patr:f=>f+'sen',
 origin:t=>'van '+(/^(?:De|Den|Het) /.test(t)?t[0].toLowerCase()+t.slice(1):t)
}
};`,
  },
  {
    why: 'How each names a daughter village: the new and upper words it strips from its mother\'s name, and how it names a place for the man who led its people out.',
    find: "man:(g,r)=>r1(r,['Villa'+g.toLowerCase().replace(/^a/,''),'Torre de '+g,'Casas de '+g])}\n};",
    replace: String.raw`man:(g,r)=>r1(r,['Villa'+g.toLowerCase().replace(/^a/,''),'Torre de '+g,'Casas de '+g])},
  portuguese:{pre:/^(?:Vila Nova de |(?:Novo|Nova|Alto|Alta|Baixo|Baixa|Velho|Velha|Grande|Pequeno|Pequena) )/,suf:/(?:(?<=\p{L}{4})nova| de (?:Cima|Baixo))$/u,
    man:(g,r)=>r1(r,['Vilar de '+g,'Casal de '+g,'Quinta de '+g,'Torre de '+g])},
  dutch:{pre:/^(?:Nieuw(?=\p{L}{4})|(?:Nieuw|Oud|Groot|Klein|Hoog|Neder|Over|Oost|West|Noord|Zuid)-|(?:Nieuwe|Oude) )/u,suf:/(?:(?<=\p{L}{4})nieuw| (?:Binnen|Buiten))$/u,
    man:(g,r)=>{const s=/s$/.test(g)?g:g+'s';return r1(r,[s+'dorp',s+'woude',s+'kerke',s+'hoeve']);}}
};`,
  },
  {
    why: 'Their shop and inn signs: a colour and an emblem in each grammar, the article agreeing with the emblem.',
    find: "dyer:'Barvírna'}},\n};",
    replace: "dyer:'Barvírna'}},\n" +
      "  portuguese:{col:['de Ouro','de Prata','de Bronze'],emb:[['Leão','m'],['Touro','m'],['Cervo','m'],['Sol','m'],['Galo','m'],['Cisne','m'],['Navio','m'],['Estrela','f'],['Coroa','f'],['Rosa','f'],['Sereia','f'],['Chave','f'],['Lua','f'],['Cruz','f'],['Âncora','f']],\n" +
      "    make:(c,e,g)=>(g==='f'?'da ':'do ')+e+' '+c,tw:{shop:'Loja',bakery:'Forno',smithy:'Ferraria',tannery:'Pelames',warehouse:'Armazém',tavern:'Taberna',inn:'Estalagem',dyer:'Tinturaria'},prefixOnly:true},\n" +
      "  dutch:{col:['Gouden','Rode','Witte','Zwarte','Groene','Blauwe','Zilveren','Vergulde'],emb:[['Leeuw','c'],['Hert','n'],['Zwaan','c'],['Haan','c'],['Ster','c'],['Kroon','c'],['Arend','c'],['Beer','c'],['Schip','n'],['Anker','n'],['Paard','n'],['Lam','n'],['Hoorn','c'],['Klok','c'],['Sleutel','c'],['Haring','c'],['Molen','c'],['Hand','c']],\n" +
      "    make:(c,e,g)=>'In '+(g==='n'?\"'t\":'de')+' '+c+' '+e,tw:{shop:'Winkel',bakery:'Bakkerij',smithy:'Smidse',tannery:'Looierij',warehouse:'Pakhuis',tavern:'Herberg',inn:'Logement',dyer:'Ververij'}},\n};",
  },
  {
    why: 'Their towns\' institutions: the windmill, the hospital, the bath, the toll house and the merchants\' hall.',
    find: "celtic:'the Guildhall'}};",
    replace: "celtic:'the Guildhall'}};\n" +
      "for(const[k,o]of Object.entries({windmill:{portuguese:p=>'Moinho de '+p,dutch:p=>'Molen van '+p},hospital:{portuguese:()=>'Hospital do Espírito Santo',dutch:()=>'Heilige Geestgasthuis'},\n" +
      "  bath:{portuguese:'Banhos',dutch:'Badstoof'},toll:{portuguese:'Portagem',dutch:'Tolhuis'},guildhall:{portuguese:'Casa dos Vinte e Quatro',dutch:'Gildehuis'}}))Object.assign(INST_NAMES[k],o);",
  },
  {
    why: 'Their town halls.',
    find: "C===CULT.norse?'Rådhus':'the Guildhall');",
    replace: "C===CULT.norse?'Rådhus':C===CULT.portuguese?'Paços do Concelho':C===CULT.dutch?'Stadhuis':'the Guildhall');",
  },
  {
    why: 'Their quarries.',
    find: "C===CULT.norse?s.name+' Steinbrudd':s.name+' Quarry';",
    replace: "C===CULT.norse?s.name+' Steinbrudd':C===CULT.portuguese?'Pedreira de '+s.name:C===CULT.dutch?'Steengroeve van '+s.name:s.name+' Quarry';",
  },
  {
    why: 'Their wharves.',
    find: "C===CULT.norse?s.name+' '+r1(r,['Brygge','Kai']):",
    replace: "C===CULT.norse?s.name+' '+r1(r,['Brygge','Kai']):C===CULT.portuguese?r1(r,['Cais','Ribeira'])+' de '+s.name:C===CULT.dutch?r1(r,['Kade','Steiger','Hoofd'])+' van '+s.name:",
  },
  {
    why: 'Their water mills.',
    find: "C===CULT.italian?'Mulino di '+s.name:s.name+' Mill';",
    replace: "C===CULT.italian?'Mulino di '+s.name:C===CULT.portuguese?'Azenha de '+s.name:C===CULT.dutch?'Watermolen van '+s.name:s.name+' Mill';",
  },
  {
    why: 'Their great houses\' town courts.',
    find: 'C===CULT.slavic?`Dům ${fam}`:`${fam} House`;}',
    replace: 'C===CULT.slavic?`Dům ${fam}`:C===CULT.portuguese?`Solar ${fam}`:C===CULT.dutch?`Huis ${fam}`:`${fam} House`;}',
  },
  {
    why: 'How often a town of theirs stands on a Roman one: Lusitania as Hispania, the Low Countries as Germany.',
    find: 'const legacy={italian:0.65,french:0.45,iberian:0.55,anglo:0.25,celtic:0.15,german:0.15}',
    replace: 'const legacy={italian:0.65,french:0.45,iberian:0.55,anglo:0.25,celtic:0.15,german:0.15,portuguese:0.55,dutch:0.15}',
  },
  {
    why: 'Their people\'s hair: the Portuguese as the Castilians, the Dutch fairer than the Germans.',
    find: 'italian:[6,3,1,0.4],iberian:[6,3,1,0.4]}[c]',
    replace: 'italian:[6,3,1,0.4],iberian:[6,3,1,0.4],portuguese:[6,3,1,0.4],dutch:[2,4,4,1]}[c]',
  },
  {
    why: 'Their colour on the map of tongues.',
    find: 'celtic:0x2f7d32,iberian:0xd35400};',
    replace: 'celtic:0x2f7d32,iberian:0xd35400,portuguese:0x922b5e,dutch:0x5dade2};',
  },
  {
    why: 'Their inheritance: the Dutch share a holding among the heirs, as the Germans do; the Portuguese leave it to the eldest, as the Castilians do.',
    find: "partible (Welsh, German, Slav, Norse). */\nconst PARTIBLE=new Set(['celtic','german','slavic','norse']);",
    replace: "partible (Welsh, German, Slav, Norse, Dutch). */\nconst PARTIBLE=new Set(['celtic','german','slavic','norse','dutch']);",
  },
  {
    why: 'Their houses\' particles: a Dutch house is known apart from the rest by its name without van, as a German one is without von.',
    find: "const houseKey=n=>n.replace(/^House /,'').replace(/^(de |von |di |da |della |del )/,'')",
    replace: "const houseKey=n=>n.replace(/^House /,'').replace(/^(de |von |van der |van den |van |di |da |della |del )/,'')",
  },
  // Fixes, again (after the tongues, so the passages taken before keep their order).
  {
    why: 'A port\'s wall was traced round a circle as wide as its farthest house. Where a bearing from the market met water at every radius, the sea up to the quay, no line could cross it, the search for the cheapest circuit failed, and the wall fell back to that circle: at Lisbon a circuit of 15.8 km, 2.5 km out on every side, where its houses stand 0.8 km out at the median. Such a bearing is marked as having no dry ground at all, so the next passages can let the line cross it. GPU_SIM.takeWallTrace executes coastal wetK, forts, wallRate, WALL_DITCH, and hope natively on GPU.',
    find: "const C=s.pos,raw=new Float32Array(WALLN),RS=6,rMin=40;\n  let demAt=null;\n  const gpuWall=typeof GPU_SIM!=='undefined'?GPU_SIM.takeWallTrace(s,margin,old):null;\n  if(gpuWall){\n    raw.set(gpuWall.raw);",
    replace: "const C=s.pos,raw=new Float32Array(WALLN),wetK=new Uint8Array(WALLN),RS=6,rMin=40;\n  let demAt=null;\n  const gpuWall=typeof GPU_SIM!=='undefined'?GPU_SIM.takeWallTrace(s,margin,old,hope):null;\n  if(gpuWall){\n    raw.set(gpuWall.raw);\n    if(gpuWall.wetK)wetK.set(gpuWall.wetK);",
  },
  {
    why: 'A bearing with no dry ground is guarded by its water: the line may cross it at any radius, and its water costs nothing to wall, unless a keep, a church or a castle\'s yard stands there.',
    find: "let top=nR-1;while(top>=0&&mul[k*nR+top]===Infinity)top--;if(top>=0&&top<minJ[k])minJ[k]=top; // a green or market at the water's edge: the water guards that side, the wall need not stand in it",
    replace: "let top=nR-1;while(top>=0&&mul[k*nR+top]===Infinity)top--;if(top>=0&&top<minJ[k])minJ[k]=top; // a green or market at the water's edge: the water guards that side, the wall need not stand in it\n" +
      "    if(top<0){wetK[k]=1;minJ[k]=0;for(let j=0;j<nR;j++){const r=rMin+j*RS,x=C.x+ca*r,z=C.z+sa*r;if(!solid.some(o=>dist2d(x,z,o.x,o.z)<(o.wallRad?castleRadius(o,Math.atan2(z-o.z,x-o.x)):o.r)))mul[k*nR+j]=0;}} // no dry ground on this bearing at all: the water is its wall, and the line may cross it anywhere",
  },
  {
    why: 'Into and out of a bearing of water the line may step any distance: its wall stops at one shore and starts again at the other.',
    find: 'for(let i=Math.max(0,j-MAXJ);i<=Math.min(nR-1,j+MAXJ);i++)',
    replace: 'const free=wetK[kk]||wetK[k-1];for(let i=free?0:Math.max(0,j-MAXJ);i<=(free?nR-1:Math.min(nR-1,j+MAXJ));i++)',
  },
  {
    why: 'Where no closed line can be found at all, each bearing is walled just beyond its own outermost houses (and its neighbours\'), not the whole town at the distance of its farthest one.',
    find: 'for(let k=0;k<WALLN;k++)raw[k]=best?rMin+best.path[k]*RS:Math.max(maxD+margin,rMin);',
    replace: 'const reach=new Float32Array(WALLN);if(!best)for(let k=0;k<WALLN;k++)for(let q=-2;q<=2;q++)for(const it of items[(k+q+WALLN)%WALLN])reach[k]=Math.max(reach[k],it.d); // no closed line at all: round each bearing\'s own outermost houses\n' +
      '  for(let k=0;k<WALLN;k++)raw[k]=best?rMin+best.path[k]*RS:Math.max(reach[k]+margin,rMin);',
  },
  {
    why: 'A bearing of water is a bank (kind 2): no wall is stood in it, and it counts to the town\'s natural defence.',
    find: 'if(keepOld[k]){lo[k]=hi[k]=rad[k]=old[k];kind[k]=s.wallKind?s.wallKind[k]:0;continue;} // the standing wall stays where it is',
    replace: 'if(keepOld[k]){lo[k]=hi[k]=rad[k]=old[k];kind[k]=s.wallKind?s.wallKind[k]:0;continue;} // the standing wall stays where it is\n' +
      '    if(wetK[k]){kind[k]=2;continue;} // no dry ground on this bearing: its water is its wall',
  },
  {
    why: 'The wall\'s bargain was struck at one rate everywhere, a house\'s protection worth 2.9 metres of wall, so a capital of rich houses was walled as meanly as a poor town, and a town that outgrew its first wall never found it worth walling again (Lisbon\'s stayed round its 52 oldest houses while 3,000 grew outside). It is now struck at the town\'s own prices, as its bid for a wall is (wallBid): a metre of curtain at what the economy charges for it (wallCost, in stone from the stone era), against the danger the burghers feel on a fifth of the mean house\'s worth (townThreat, townWorth\'s 25 years\' rents).',
    find: "function townWorth(s){ // current houses and shops at 25 years' rents: what a wall protects",
    replace: "function wallRate(s){ // a metre of curtain in houses' protection, at the town's own prices: what the metre costs (wallCost, in stone from the stone era) over the danger the burghers feel (townThreat) on a fifth of the mean house's worth (townWorth's 25 years' rents). A rich or frightened town walls wide; a poor one at peace only its densest quarter\n" +
      "  let n=0;for(const b of s.buildings)if(b.state==='sound'&&!b.inst)n++; // the houses townWorth reckons\n" +
      "  const guard=townThreat(s)*0.2*townWorth(s)/Math.max(1,n);return guard>0?clamp(wallCost(s,AD()>=1150,1)/guard,0.02,2):0.35;}\n" +
      "function townWorth(s){ // current houses and shops at 25 years' rents: what a wall protects",
  },
  {
    why: 'The trace takes its rate from wallRate.',
    find: 'const lam=0.35,MAXJ=10; // value of a house in metres of wall; how far the line may step out between sectors',
    replace: 'const lam=wallRate(s),MAXJ=10; // a metre of wall in houses\' protection at the town\'s own prices; how far the line may step out between sectors',
  },
  {
    why: 'The town\'s land was valued over a square sized by the extent it records (extentR), and that is set only when its layout is finished: all through its generated past the square was a hamlet\'s, 240 m across Lisbon\'s 2.5 km, so nine houses in ten stood "beyond the town" at three tenths of their rent, and every bargain priced by rents (the wall, a landlord\'s house, a lane) was struck in a town worth a quarter of what it was. The square now reaches as far as the town\'s own buildings do, nine in ten and a little more (extent\'s measure), whenever it is asked, so the generated past and the lived years value the same houses alike.',
    find: 'function lvInputs(s){\n',
    replace: 'function lvReach(s){ // how far round its centre a town\'s land is valued: its wall, its recorded extent, or as far as nine buildings in ten of it now stand (extent\'s 0.92, counted by the 16 m cell), whichever is widest, and a margin of fields\n' +
      "  const C=s.pos,d=[];let far=0;for(const b of s.buildings)if(!b.removed&&b.state!=='gone'){const r=dist2d(b.x,b.z,C.x,C.z);d.push(r);if(r>far)far=r;}\n" +
      '  let reach=0;if(d.length){const bins=new Uint32Array(Math.floor(far/LVC)+1),want=Math.ceil(d.length*0.92);for(const r of d)bins[Math.floor(r/LVC)]++;let k=0,c=bins[0];while(c<want&&k<bins.length-1)c+=bins[++k];reach=(k+1)*LVC;}\n' +
      '  return Math.max(s.wallR||0,s.extentR||s.radius||100,reach)+90;}\n' +
      'function lvInputs(s){\n',
  },
  {
    why: 'Both the field and its cold reckoning take their square from lvReach.',
    find: 'const R=Math.max(s.wallR||0,(s.extentR||s.radius||100))+90,x0=s.pos.x-R,z0=s.pos.z-R,n=Math.ceil(2*R/LVC),N=n*n',
    replace: 'const R=lvReach(s),x0=s.pos.x-R,z0=s.pos.z-R,n=Math.ceil(2*R/LVC),N=n*n',
    count: 2,
  },
  {
    why: 'A town\'s builders took its lots in order of distance from its centre, spaced them by that distance, and cut a new lane only once every lot out to the year\'s reach was gone, so a town ran out along its roads at a few houses to the hectare before it filled the ground behind its main streets (Lisbon in 1550: 15 to 20 houses a hectare in its core, 2 to 8 in ribbons out to 1.8 km, against the 40 to 80 of a walled town of the time). Distance only stood in for what the economy already prices: the rent of a home at the spot (lvField: a walk to work, the market, the safety of the walls, away from the stink of the tanyards). The layout now reads that rent, as a share of the dearest in the town, wherever it read distance for it.',
    find: '  const gapFor=c=>',
    replace: `  let dearR=null,dearY=-1;const dearAgain=()=>{dearR=null;}; // how dear a lot's ground is, 0 to 1 of the dearest in the town: the economy's rent there (dearReader), read again each year and whenever the layout asks
  const dearOf=(p,use='res')=>{if(isVil)return 0;if(!dearR||dearY!==year()){dearR=dearReader(s);dearY=year();}return dearR(p.mx??p.x,p.mz??p.z,use);};
  const districtOf=(c,arch)=>isVil?(c.d<Rmax*0.5?(c.d<Rmax*0.25?'market':'artisan'):'residential'):dearDistrict(dearOf(c,'biz'),arch); // the quarter a lot stands in: in a town by the custom its ground draws (dearDistrict), in a village by its lie about the green
  const accessM=new WeakMap(),access=(c,g=streetGraph(s))=>{const m=accessM.get(c);if(m&&m.g===g&&m.q===c.st.planQ)return m.v;const v=frontageAccess(s,c,g);accessM.set(c,{g,q:c.st.planQ,v});return v;}; // whether a lot here meets the streets, read once while they stand as they are
  const covered=c=>{if(isVil)return false;const px=-c.uz*c.side,pz=c.ux*c.side,set=c.hw+4.05,F={x:c.mx+px*set,z:c.mz+pz*set,w:4.6,d:3,rot:-Math.atan2(c.uz,c.ux)}; // the ground any town lot here would take (the narrowest, shallowest house, set furthest back): built on, no lot here can stand
    for(const o of placed.near(F.x,F.z,Math.hypot(F.w,F.d)/2))if(!o.removed&&obbOverlap(F,o))return true;return false;};
  const gapFor=c=>`,
  },
  {
    why: 'Houses stand shoulder to shoulder where the ground is dear, with room between where it is cheap.',
    find: 'isVil?4.5:(burnAt(c.mx,c.mz)?0.3:c.d<Rmax*0.25?0.35:c.d<Rmax*0.5?1:2.2);',
    replace: 'isVil?4.5:(burnAt(c.mx,c.mz)?0.3:dearOf(c)>=0.45?0.35:dearOf(c)>=0.2?1:2.2); // shoulder to shoulder where the ground is dear, room between where it is cheap',  },
  {
    why: 'A town\'s lots were taken in a shuffled order along each street (each step of frontage drew its own place in the queue), so its houses fell where the dice put them, and the gaps left between them were too short for another house: a street built up as a car park fills, about half its frontage, however dear its ground. A town\'s plots are laid out along a street one after another, from its dear end; a village\'s still fall where they will.',
    find: 'for(const side of[-1,1])out.push({mx,mz,ux,uz,side,hw:st.hw,st,d:dist2d(mx,mz,C.x,C.z),j:rr()*18});',
    replace: 'for(const side of[-1,1])out.push({mx,mz,ux,uz,side,hw:st.hw,st,d:dist2d(mx,mz,C.x,C.z),j:isVil?rr()*18:run});',
  },
  {
    why: 'One draw for the street.',
    find: '    const out=[];const pts=st.pts;',
    replace: '    const out=[];const pts=st.pts,run=rr()*18; // a town street\'s place in the queue, one draw for its whole frontage',
  },
  {
    why: 'The lots are taken dearest first: a lot on the dearest ground stands as near as the centre would from the town\'s reach. Distance breaks the ties where the rent is flat.',
    find: '+(s.wallRad&&wallSide(c.mx,c.mz)>0?140:0);',
    replace: '+(s.wallRad&&wallSide(c.mx,c.mz)>0?140:0)-(focus?0:Rmax*dearOf(c));',
  },
  {
    why: 'A fill may be held to ground at least so dear.',
    find: 'const fill=(target,maxD)=>{\n    const all=[];\n    for(const st of s.streets)if(!st.hidden)for(const c of candsOf(st))if(!c.done&&c.d<maxD&&frontageAccess(s,c))all.push(c);',
    replace: 'const fill=(target,maxD,floor=0)=>{ // floor: no lot on ground cheaper than this share of the dearest\n    const all=[],g=streetGraph(s); // a fill builds houses, not streets: one graph serves it throughout\n    for(const st of s.streets)if(!st.hidden)for(const c of candsOf(st))if(!c.done&&c.d<maxD&&(floor<=0||dearOf(c)>=floor)&&access(c,g))all.push(c);',
  },
  {
    why: 'Lanes are cut from the dearest ground first, and a lane may be held to ground at least so dear.',
    find: 'const branch=(n,hidden,reach)=>{',
    replace: 'const branch=(n,hidden,reach,floor=0)=>{',
  },
  {
    why: 'Where a lane may start.',
    find: 'if(d>18&&d<ext*1.25+30){',
    replace: 'if(d>18&&d<ext*1.25+30&&(floor<=0||dearOf(pts[i])>=floor)){',
  },
  {
    why: 'Which lanes start first.',
    find: 'for(const o of starts)o.k=o.d+rr()*60;starts.sort((a,b)=>a.k-b.k); // the nearest first, give or take:',
    replace: 'for(const o of starts)o.k=o.d+rr()*60-Rmax*dearOf(o.p);starts.sort((a,b)=>a.k-b.k); // the dearest ground first, then the nearest, give or take:',
  },
  {
    why: 'Into the dear ground of a built-up town a lane seldom goes: its mouth wants a gap in the frontage wider than a plot, and behind the frontage it soon meets the backs of the next street\'s houses, so the middles of a town\'s blocks lay empty, 100 to 200 m across. Its yards were reached as a town\'s were, by closes and wynds: where no lane will go into dear ground, a close is cut, 2.6 m wide, as short as the yards behind allow (16 m), as near as 16 m to the next, through a gap in the frontage or through a plot bought whole, its house and the sheds of its yard (never a church, a hall or a work). Only while the town is held to its dear ground (floor), so never in play, where a cut street is bought by its own reckoning.',
    find: '      if(s.streets.some(t=>t!==o.st&&t.kind===\'lane\'&&(dist2d(t.pts[0].x,t.pts[0].z,o.p.x,o.p.z)<40||dist2d(t.pts[t.pts.length-1].x,t.pts[t.pts.length-1].z,o.p.x,o.p.z)<25)))continue;\n      const side=rr()<0.5?1:-1,hd=Math.atan2(o.tz,o.tx)+side*Math.PI/2+(rr()-0.5)*0.5,len=40+rr()*120,hw=HW*0.78;\n      let lane=null;\n      for(const M of mouths(o.p,o.a,o.b,hd,o.st.hw+2,o.st,hw)){const r=walk(M.m.x,M.m.z,hd,len,o.st,hw);if(r.pts.length>=4||r.joined){lane=[M.p,M.m,...r.pts];break;}}\n      if(!lane)continue;\n      addStreet(lane,hw,\'lane\',{hidden});made++;',
    replace: '      const crowd=(a,b)=>s.streets.some(t=>t!==o.st&&t.kind===\'lane\'&&(dist2d(t.pts[0].x,t.pts[0].z,o.p.x,o.p.z)<a||dist2d(t.pts[t.pts.length-1].x,t.pts[t.pts.length-1].z,o.p.x,o.p.z)<b)),wide=!crowd(40,25);\n      if(!wide&&!(floor>0&&!crowd(16,10)))continue; // a close may open nearer its neighbours than a lane\n      const side=rr()<0.5?1:-1,hd=Math.atan2(o.tz,o.tx)+side*Math.PI/2+(rr()-0.5)*0.5,len=40+rr()*120,hw=HW*0.78;\n      let lane=null,lw=hw;\n      if(wide)for(const M of mouths(o.p,o.a,o.b,hd,o.st.hw+2,o.st,hw)){const r=walk(M.m.x,M.m.z,hd,len,o.st,hw);if(r.pts.length>=4||r.joined){lane=[M.p,M.m,...r.pts];break;}}\n      if(!lane&&floor>0){const cw=1.3; // where no lane will go into dear ground, a close: a narrow way into the yards behind, as short as they allow, through a gap in the frontage or a plot bought whole (its house and the sheds of its yard)\n        for(const M of mouths(o.p,o.a,o.b,hd,o.st.hw+2,o.st,cw)){const r=walk(M.m.x,M.m.z,hd,len,o.st,cw);if(r.pts.length>=2||r.joined){lane=[M.p,M.m,...r.pts];lw=cw;break;}}\n        if(!lane){const q=o.p,m={x:q.x+Math.cos(hd)*(o.st.hw+2),z:q.z+Math.sin(hd)*(o.st.hw+2)},yard={x:q.x+Math.cos(hd)*(o.st.hw+24),z:q.z+Math.sin(hd)*(o.st.hw+24)},pull=laneBlockers(q,yard,cw),homes=pull.filter(b=>HOME.has(b.arch)||b.arch===\'shop\');\n          if(pull.length&&pull.length<=3&&homes.length<=1&&pull.every(b=>!stands(b)&&(homes.includes(b)||b.arch===\'shed\'))&&buildable(m.x,m.z)&&!nearStreet(m.x,m.z,0.5,o.st)){for(const b of pull)b.removed=true;const r=walk(m.x,m.z,hd,len,o.st,cw);for(const b of pull)b.removed=false;\n            if(r.pts.length>=2||r.joined){pull.forEach(unplace);built=s.buildings.length;lane=[q,m,...r.pts];lw=cw;}}}}\n      if(!lane)continue;\n      addStreet(lane,lw,\'lane\',{hidden});made++;',
  },
  {
    why: 'Each age, the town builds on its dear ground before its cheap: when the frontage of its dear ground is taken, lanes are cut into the ground behind it, and their frontage is built, before the town is let onto cheaper ground, the rents read again as it stands. A town so packs its core and thins outward by its own rents (Alonso\'s bid-rent, at street scale), instead of running out along its roads.',
    find: '    fill(target,maxD);\n    for(let t=0;t<8&&built<target;t++){if(!branch(isCap?6:isTown?4:2,false))break;fill(target,maxD);}',
    replace: '    dearAgain(); // the rents of the town as it now stands\n' +
      '    if(!isVil)for(let floor=0.5,t=0;t<80&&built<target&&floor>0.04;t++){const b0=built;fill(target,maxD,floor);if(built>=target)break;if(!(built>b0||!t)||!branch(isCap?6:isTown?4:2,false,undefined,floor)){floor*=0.7;dearAgain();}} // cheaper ground only when no lane will go into the dear, or the last went unbuilt\n' +
      '    fill(target,maxD);\n    for(let t=0;t<8&&built<target;t++){if(!branch(isCap?6:isTown?4:2,false))break;fill(target,maxD);}',
  },
  {
    why: 'A burgher house stands hard against its neighbours where the ground is dear, and is built as one (gable to the street on a narrow, deep plot) wherever a town\'s ground is worth dividing so, as well as on its main streets.',
    find: "(c.d<Rmax*0.55||c.st.kind==='road'||c.st.market||c.st.neu)",
    replace: "(dearOf(c)>=0.15||c.st.kind==='road'||c.st.market||c.st.neu)",
  },
  {
    why: 'Its gap; and a burgher house was set where its lot fell, up to a step of frontage (2.2 m) short of its neighbour, so a terrace of them stood a metre or two apart. It is set hard against the nearer burgher house on its side of the same street, at the street\'s gap, where that still fits: a row of houses sharing their walls.',
    find: "        gap=c.d<Rmax*0.3||c.st.neu?0.12:Math.min(gap,0.6);extra.back={x:px,z:pz};hm=0.95+rr()*0.3+(tier===2?0.15:0);",
    replace: "        gap=dearOf(c)>=0.5||c.st.neu?0.12:Math.min(gap,0.6);extra.back={x:px,z:pz};hm=0.95+rr()*0.3+(tier===2?0.15:0);\n" +
      "        {let to=0,slack=1e9;for(const o of placed.near(f.x,f.z,front+10)){if(o.removed||o.state==='gone'||!o.back||o.st!==c.st)continue; // against the nearer burgher house on this side of the street\n" +
      "          const al=(o.x-f.x)*c.ux+(o.z-f.z)*c.uz,ac=(o.x-f.x)*px+(o.z-f.z)*pz,sl=Math.abs(al)-(f.d+o.d)/2-gap;if(Math.abs(ac)<3&&sl>0.05&&sl<front&&sl<slack){slack=sl;to=Math.sign(al);}}\n" +
      "          if(to){const g={...f,x:f.x+c.ux*to*slack,z:f.z+c.uz*to*slack};if(fits(g,gap,false,ownProject))f=g;}}",
  },
  {
    why: 'Filling a town by its rents, its builders went over every frontage of it a few hundred times, each time asking again whether the lot met the streets (the street graph read afresh, 700,000 times for Lisbon) and what trade would pay there, for lots a house already stood on, so laying Lisbon out took four minutes. The street graph is passed to whoever holds it, and the answer kept while the streets stand as they are; and a lot is given up at once where a house stands on the ground any lot there would take.',
    find: 'function frontageAccess(s,c){\n  const p={x:c.mx,z:c.mz};if(streetAccessAt(s,p))return true;',
    replace: 'function frontageAccess(s,c,g=streetGraph(s)){ // g: the street graph, from a caller that holds it\n  const p={x:c.mx,z:c.mz};if(streetAccessAt(s,p,g))return true;',
  },
  {
    why: 'Its ends.',
    find: 'return [P[0],P.at(-1)].some(q=>streetAccessAt(s,q));',
    replace: 'return [P[0],P.at(-1)].some(q=>streetAccessAt(s,q,g));',
  },
  {
    why: 'A lot is asked once whether it meets the streets.',
    find: 'if(!frontageAccess(s,c))return null;',
    replace: 'if(!access(c))return null;',
  },
  {
    why: 'A lot built over is given up.',
    find: 'if(!buildLot(c,tierFor(c,curE))){c.fail=(c.fail||0)+1;if(c.fail>2)c.done=true;}',
    replace: 'if(covered(c)){c.done=true;continue;} // a house stands where any lot here would go\n      if(!buildLot(c,tierFor(c,curE))){c.fail=(c.fail||0)+1;if(c.fail>2)c.done=true;}',
  },
  {
    why: 'A household looking for a home took the one nearest its work it could afford among those with a floor free, so the households of a town filled the floors of its dearest houses while whole houses at its edge stood empty (Lisbon in 1550, laid out by its rents: 6,622 households in 4,396 houses, 1,088 of them empty) and fell for want of a tenant. It takes a house to itself while one of those it looks over stands empty, and shares a house only when none does.',
    find: 'if(!(cap.get(x)>0)||!housingEligible(x,h))continue;const v=(shared?homeScore(h,s,x.x,x.z,x.st,wk,F||(F=lvField(s))):homeScore(h,s,x.x,x.z,x.st,wk))+(TILLERS.has(h.tr)&&(x.arch===\'house\'||x.arch===\'longhouse\'||x.arch===\'cot\')?0.4:0);if(v>bs){bs=v;b=x;}}} // the nearest to its work it can afford',
    replace: 'if(!(cap.get(x)>0)||!housingEligible(x,h))continue;const v=(shared?homeScore(h,s,x.x,x.z,x.st,wk,F||(F=lvField(s))):homeScore(h,s,x.x,x.z,x.st,wk))+(TILLERS.has(h.tr)&&(x.arch===\'house\'||x.arch===\'longhouse\'||x.arch===\'cot\')?0.4:0)-(x.hh.length?1e6:0);if(v>bs){bs=v;b=x;}}} // the nearest to its work it can afford, in a house to itself while one it looks over stands empty',
  },
  {
    why: 'A street graph found where each street end meets another street by measuring it against every node of the town, so for a great town each new graph cost some 50 million measurements (80 ms for Lisbon), and its layout, opening a lane between one round of building and the next, made one 400 times. An end is measured against the nodes within reach of it, found in the graph\'s own grid, in the same order.',
    find: '  for(const e of ends){let b=-1,bd=10;for(let i=0;i<N.length;i++){if(N[i].st===N[e].st)continue;const d=dist2d(N[i].x,N[i].z,N[e].x,N[e].z);if(d<bd&&accessClear(N[e],N[i])){bd=d;b=i;}}if(b>=0)link(e,b);} // T-junctions',
    replace: '  for(const e of ends){let b=-1,bd=10;const E=N[e],k0=Math.floor(E.x/cell),k1=Math.floor(E.z/cell),near=[];for(let a=-2;a<=2;a++)for(let c=-2;c<=2;c++){const L=H.get((k0+a)+\',\'+(k1+c));if(L)for(const i of L)near.push(i);}near.sort((p,q)=>p-q); // the nodes within 10 m, in the order they were made\n    for(const i of near){if(N[i].st===E.st)continue;const d=dist2d(N[i].x,N[i].z,E.x,E.z);if(d<bd&&accessClear(E,N[i])){bd=d;b=i;}}if(b>=0)link(e,b);} // T-junctions',
  },
  {
    why: 'A lot the town wanted as a shop, where its ground is worth dividing into narrow deep plots, was built as a burgher house and no more: the shop\'s callings (chandler, spicer) went with it, so Lisbon laid out by its rents kept one shop of 61, and not one chandler or spicer of the 900 it had. It is built as a burgher house opened as a shop, as the town\'s change of use opens one.',
    find: 'arch=\'burgher\';const depth=11+rr()*4',
    replace: 'if(arch===\'shop\'){extra.home0=\'burgher\';extra.arch=\'shop\';} // its form a burgher house\'s, its use a shop\'s\n        arch=\'burgher\';const depth=11+rr()*4',
  },
  {
    why: 'Why the shop opened there.',
    find: 'if(c._why&&!HOME.has(arch))extra.why=c._why;c._why=null;',
    replace: 'if(c._why&&!HOME.has(extra.arch||arch))extra.why=c._why;c._why=null;',
  },
  {
    why: "A town wall stood with houses hard against it on both sides: nothing but the 7 m of its own line was kept, so at Lisbon the suburbs ran up to the curtain's foot. A curtain had its ditch and a berm outside it, where no house might stand; that breadth (WALL_DITCH, 24 m) is now kept open on every circuit, the trace's, a lord's and a player's.",
    find: "const WALLN=144;\n",
    replace: "const WALLN=144,WALL_DITCH=24; // the bearings of a circuit; the breadth kept open outside a curtain, its ditch and the berm beyond, where no house may stand\n",
  },
  {
    why: "The trace is told what the town walls for beyond what stands (wallHope).",
    find: "function traceWall(s,margin,old){ // old: the standing circuit, if any — reusing it costs next to nothing",
    replace: "function traceWall(s,margin,old,hope){ // old: the standing circuit, if any — reusing it costs next to nothing; hope: what the town walls for beyond what stands (wallHope)",
  },
  {
    why: "A wall was traced round the houses standing on the day it was begun and no further, so a town that went on growing (Lisbon's 1550 board drew its circuit at 1,550 homes and grew to 4,447) spread at once outside it: its circuit took in 25 ha and 949 of its 4,447 homes. Walls were raised for the town their builders meant to have, the ground they would build on taken in as far as they and their lord could pay (Lisbon's Fernandine wall of 1373 took in 100 ha, much of it gardens). The trace now values the dearest unbuilt ground the town will build next (by lvField's rents, as the layout builds), until it holds the growth hoped for, at 40 houses to the hectare and half a standing house's worth, a hope and not yet a rent.",
    find: "    items[((Math.round(a/dA))%WALLN+WALLN)%WALLN].push({d,v:worth(b)});maxD=Math.max(maxD,d);\n  }\n",
    replace: "    items[((Math.round(a/dA))%WALLN+WALLN)%WALLN].push({d,v:worth(b)});maxD=Math.max(maxD,d);\n  }\n  /* A wall is raised for the town it will be as well as the one that stands: the burghers, and a lord who can pay, take in\n     the ground they mean to build on, so the next generation's houses stand inside it. That ground is the dearest the town\n     has not yet built (as its layout builds, by lvField's rents), taken until it holds the houses hoped for (hope.grow) at\n     40 to the hectare of a built quarter, and none across the river, where the wall keeps to the near bank. Each is weighed\n     at half a standing house, a hope and not yet a rent, and less while the wall it asks is more than they can pay (hope.budget). */\n  const futK=Array.from({length:WALLN},()=>[]);\n  if(hope&&hope.grow>0){\n    const F=lvField(s),AH=250,G=4,RB=24,R1=maxD+300,occ=new Map(),key=(k,r)=>Math.floor((((k%WALLN)+WALLN)%WALLN)/G)*1000+Math.floor((r-rMin)/RB),cand=[];\n    for(const b of s.buildings){if(b.removed||b.rural)continue;const r=dist2d(b.x,b.z,C.x,C.z);if(r>=rMin&&r<R1){const q=key(Math.round(Math.atan2(b.z-C.z,b.x-C.x)/dA),r);occ.set(q,(occ.get(q)||0)+Math.max(1,b.w*b.d/90));}} // what of each block of ground is built: a house, or a great building by its floor\n    for(let g=0;g<WALLN/G;g++)for(let r=rMin;r+RB<=R1;r+=RB){const a=(g*G+(G-1)/2)*dA,rc=r+RB/2,x=C.x+Math.cos(a)*rc,z=C.z+Math.sin(a)*rc,ci=toCell(x),cj=toCell(z),i=cIdx(ci,cj);\n      if(W.water[i]===1||W.h[i]<=1||slopeAt(ci,cj)>=0.35||riverAt(x,z,2)||lakeAt(s,x,z,0)||solid.some(o=>dist2d(x,z,o.x,o.z)<o.r))continue;\n      const free=G*dA*rc*RB/AH-(occ.get(key(g*G,r))||0);if(free>0.5)cand.push({g,r,x,z,free,rent:lvAtField(F,x,z,'res')});}\n    cand.sort((p,q)=>q.rent-p.rent);let left=hope.grow;\n    for(const c of cand){if(left<=0)break;if(across(c))continue;const h=Math.min(c.free,left);left-=h;maxD=Math.max(maxD,c.r+RB);\n      for(let q=0;q<G;q++)for(let t=0;t<RB;t+=RS)futK[c.g*G+q].push({d:c.r+t+RS/2,v:h/(G*RB/RS)});}\n  }\n",
  },
  {
    why: "The hoped-for ground is valued apart from the houses that stand, so it can be weighed down to what the town can pay.",
    find: ",mul=new Float32Array(WALLN*nR),minJ=new Int16Array(WALLN);",
    replace: ",mul=new Float32Array(WALLN*nR),minJ=new Int16Array(WALLN),valF=new Float32Array(WALLN*nR);",
  },
  {
    why: "Each bearing's hoped-for ground is summed outward as its houses are.",
    find: "    for(const it of items[k]){const j0=clamp(Math.ceil((it.d+margin-rMin)/RS),0,nR-1);val[k*nR+j0]+=it.v;}\n    for(let j=1;j<nR;j++)val[k*nR+j]+=val[k*nR+j-1];",
    replace: "    for(const it of items[k]){const j0=clamp(Math.ceil((it.d+margin-rMin)/RS),0,nR-1);val[k*nR+j0]+=it.v;}\n    for(const it of futK[k]){const j0=clamp(Math.ceil((it.d+margin-rMin)/RS),0,nR-1);valF[k*nR+j0]+=it.v;} // the ground it hopes to build on\n    for(let j=1;j<nR;j++){val[k*nR+j]+=val[k*nR+j-1];valF[k*nR+j]+=valF[k*nR+j-1];}",
  },
  {
    why: "A line run within its ditch's breadth inside a house pulls that house down as surely as one run through it, so the trace charges it so, and a new circuit is drawn clear of a suburb's edge or beyond it rather than along it.",
    find: "const j0=Math.max(0,Math.ceil((D-h-7-rMin)/RS)),j1=",
    replace: "const j0=Math.max(0,Math.ceil((D-h-WALL_DITCH-rMin)/RS)),j1=",
  },
  {
    why: "Says so.",
    find: "/* a house standing on the line is pulled down for it (clearWallLine):",
    replace: "/* a house standing on the line, or in the ditch and berm outside it (WALL_DITCH), is pulled down for it (clearWallLine):",
  },
  {
    why: "The hoped-for ground is weighed at half a standing house's worth while the circuit it asks costs no more than the town and its lord can lay out (hope.budget); past that (or past four fifths of it, a fifth kept back for setting the line out on crests and banks, which lengthens it) it is weighed down, by halving, until the circuit is one they can pay for, and a town too poor for any headroom walls only what stands, as before.",
    find: "  let open=solve(null),closed=open&&solve(open.path[0]);",
    replace: "  if(hope&&futK.some(L=>L.length)){ // the hope at half a standing house, less while the wall it asks is more than the town and its lord can pay\n    const valH=val.slice(),metre=wallCost(s,AD()>=1150,1),at=w=>{for(let i=0;i<val.length;i++)val[i]=valH[i]+w*valF[i];},\n      line=()=>{let o=solve(null),c=o&&solve(o.path[0]);if(!o){const m=minJ.slice();minJ.fill(0);o=solve(null);c=o&&solve(o.path[0]);minJ.set(m);}return c||o;},\n      cost=P=>{if(!P)return 0;let L=0;for(let k=0;k<WALLN;k++){const k1=(k+1)%WALLN,r0=rMin+P.path[k]*RS,r1=rMin+P.path[k1]*RS;if(wetK[k]||wetK[k1]||old&&Math.abs(r0-old[k])<=RS*0.75&&Math.abs(r1-old[k1])<=RS*0.75)continue;L+=Math.hypot(dA*(r0+r1)/2,r1-r0);}return L*metre;}; // the new curtain's price: none where water is the wall or the old wall serves\n    const cap=hope.budget*0.8;let w=0.5;at(w);if(cost(line())>cap){let lo=0,hi=w;for(let t=0;t<6;t++){const m=(lo+hi)/2;at(m);if(cost(line())>cap)hi=m;else lo=m;}at(lo);} // a fifth kept back for setting the line out on its crests and banks\n  }\n  let open=solve(null),closed=open&&solve(open.path[0]);\n",
  },
  {
    why: "Raising a wall pulls down what stands on its line and in its ditch outside, and one test (inWallStrip) says which houses those are for the trace's walls, a lord's plan and a player's alike.",
    find: "function clearWallLine(s){ // houses standing on the new wall line are pulled down to make way for it\n  const C=s.pos,gone=[];\n  for(const b of s.buildings){\n    if(b.inst)continue;\n    let inn=0,out=0,near=false;\n    for(const c of obbCorners(b.x,b.z,b.w,b.d,b.rot)){const wd=dist2d(c.x,c.z,C.x,C.z)-wallRadAt(s,Math.atan2(c.z-C.z,c.x-C.x));if(Math.abs(wd)<7)near=true;if(wd<0)inn++;else out++;}\n    if(near||(inn&&out))gone.push(b);\n  }\n  return gone;\n}\n",
    replace: "function inWallStrip(C,rad,b){ // whether a building stands on a wall's line (within 7 m inside it), in the ditch and berm kept open outside it (WALL_DITCH), or across it\n  const R={wallRad:rad};let inn=0,out=0;\n  for(const c of obbCorners(b.x,b.z,b.w,b.d,b.rot)){const wd=dist2d(c.x,c.z,C.x,C.z)-wallRadAt(R,Math.atan2(c.z-C.z,c.x-C.x));if(wd>-7&&wd<WALL_DITCH)return true;if(wd<0)inn++;else out++;}\n  return inn>0&&out>0;\n}\nfunction clearWallLine(s){ // houses standing on the new wall line, or in its ditch outside, are pulled down to make way for it\n  const gone=[];\n  for(const b of s.buildings)if(!b.inst&&inWallStrip(s.pos,s.wallRad,b))gone.push(b);\n  return gone;\n}\n",
  },
  {
    why: "No house is built in a wall's ditch, as none is on a bastioned trace's glacis.",
    find: "if(s.wallRad){const wd=wallSide(cx,cz);if(Math.abs(wd)<7)return false;if(s.bastions&&wd>0&&wd<70)return false;",
    replace: "if(s.wallRad){const wd=wallSide(cx,cz);if(wd>-7&&wd<(s.bastions?70:WALL_DITCH))return false;",
  },
  {
    why: "What a town walls for beyond what stands: the buildings its next generation will add (in the generated past the era to come, live a quarter again of what stands) and what it and its lord can lay out on the wall (live, the murage in its chest, which the town's bid for a wall requires; in the generated past a generation's murage at tickRepairs' rate, as much again in a capital from its lord), never more than the wall is worth to them (wallStake).",
    find: "  const newCircuit=margin=>{",
    replace: "  const wallHope=isLive=>{ // what the town walls for beyond what stands (traceWall's hope): the buildings its next generation will add and what it and its lord can lay out on the wall, never more than the wall is worth to them\n    const n=s.buildings.length,grow=isLive||curE+1>=E?Math.round(n*0.25):Math.max(Math.round(count*FRAC[curE+1])-n,Math.round(n*0.25));\n    return{grow,budget:Math.min(isLive?means(s):townWorth(s)*0.04*(0.5+townThreat(s))*(isCap?2:1),wallStake(s))};}; // live, the murage in its chest; in the generated past a generation's murage, as much again in a capital from its lord\n  const newCircuit=margin=>{\n",
  },
  {
    why: "A circuit is traced for the town's hope as well as its houses.",
    find: "    const oldW=s.wallR,oldNat=s.natDef;\n    traceWall(s,margin,old);",
    replace: "    const oldW=s.wallR,oldNat=s.natDef;\n    traceWall(s,margin,old,wallHope(live));",
  },
  {
    why: "So is the circuit a town bids for (wallBid), out of the murage in its chest.",
    find: "traceWall(t,bast?20:14,s.wallRad);",
    replace: "traceWall(t,bast?20:14,s.wallRad,wallHope(true));",
  },
  {
    why: "And wallSpec passes the town's hope to GPU_SIM.prepareWallPlans so the GPU wall DP solves the exact coastal+hope trace ahead of wallBid.",
    find: "return{margin:bast?20:14,villageOut:first?(oldVil?true:s.villageOut):false,old:s.wallRad||null};},",
    replace: "return{margin:bast?20:14,villageOut:first?(oldVil?true:s.villageOut):false,old:s.wallRad||null,hope:wallHope(true)};},",
  },
  {
    why: "What a wall is worth to the burghers, as their bid weighs it, is one reckoning (wallStake), shared by the bid and the trace's budget.",
    find: "function circuitLen(s,fresh){",
    replace: "function wallStake(s){return townThreat(s)*townWorth(s)*(s.wallRad?outsideFrac(s):1)*0.2;} // what a wall is worth to the burghers: the danger they feel on all that stands, or, for a wider circuit, on what stands outside the old\nfunction circuitLen(s,fresh){",
  },
  {
    why: "The bid takes its stake from wallStake.",
    find: "first=!s.wallRad,stake=townThreat(s)*townWorth(s)*(first?1:outsideFrac(s))*0.2,floor",
    replace: "first=!s.wallRad,stake=wallStake(s),floor",
  },
  {
    why: "A town's planned circuit buys out the houses in its ditch as well as on its line.",
    find: "&&!b.inst&&lineHitsBldg(b,path,7));",
    replace: "&&!b.inst&&(lineHitsBldg(b,path,7)||inWallStrip(s.pos,P.rad,b)));",
  },
  {
    why: "So does a circuit the player draws.",
    find: "const hit=s.buildings.filter(b=>{if(!live(b)||b.inst)return false;let inn=0,out=0,near=false;\n      for(const c of obbCorners(b.x,b.z,b.w,b.d,b.rot)){const wd=dist2d(c.x,c.z,C.x,C.z)-at(Math.atan2(c.z-C.z,c.x-C.x));if(Math.abs(wd)<7)near=true;if(wd<0)inn++;else out++;}return near||inn&&out;});",
    replace: "const hit=s.buildings.filter(b=>live(b)&&!b.inst&&inWallStrip(C,rad,b)); // on its line or in its ditch",
  },
  {
    why: "Its bill says so.",
    find: "house${hit.length===1?'':'s'} on its line bought out:",
    replace: "house${hit.length===1?'':'s'} on its line or in its ditch bought out:",
  },
  {
    why: "A town's rent of a spot (lvField) is read one way wherever its builders weigh it: in its layout and in its live growth, for a home's ground and a business's.",
    find: 'function tickGrowthFabric(s){',
    replace: `/* How dear a spot's ground is, 0 to 1 of the dearest in the town, for a home ('res') or a business ('biz'): the economy's
   rent there (lvField), read smoothly between its cells so a street's rent falls evenly along it; ground beyond the
   field is the town's cheap edge. A village's ground is not let by the spot. */
function dearReader(s){if(s.kind==='village')return()=>0;const F=lvField(s),n=F.cells,top={res:1e-6,biz:1e-6};for(const v of F.res)if(v>top.res)top.res=v;for(const v of F.biz)if(v>top.biz)top.biz=v;
  return(x,z,use='res')=>{const u=clamp((x-F.x0)/LVC-0.5,0,n-1),v=clamp((z-F.z0)/LVC-0.5,0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),a=u-i,b=v-j,R=F[use],k=j*n+i;
    const r=(R[k]*(1-a)+R[k+1]*a)*(1-b)+(R[k+n]*(1-a)+R[k+n+1]*a)*b,out=Math.max(Math.abs(x-F.x0-n*LVC/2),Math.abs(z-F.z0-n*LVC/2))>n*LVC/2?0.3:1;return r*out/top[use];};}
/* What a town's builders put up on ground as dear as this, of the dearest in the town: a cottage where it is cheap, a house
   of two storeys where its rent pays for one, and of three in stone on the town's best ground. A town's rents are flat
   within its walls and fall away outside them, so the steps stand high (Lisbon in 1550: half its houses within the walls
   on ground at four-fifths of its dearest rent or more, nine in ten outside them on ground at less than half). */
const DEAR_TIER=Object.freeze([0.8,0.9]);
function dearTier(dear){return dear>=DEAR_TIER[1]?2:dear>=DEAR_TIER[0]?1:0;}
/* The quarter a town's lot stands in, by the custom its ground draws (its business rent, of the dearest in the town): the
   market where trade is dearest, the craftsmen's streets about it, and homes beyond; a works that stinks, burns or wants
   the water (a tannery, a dyer's, a mill, a forge) stands among the craftsmen wherever it is. */
const DEAR_DISTRICT=Object.freeze([0.5,0.6]),DISTRICT_WORKS=new Set(['tannery','dyer','mill','windmill','smithy','sawmill','kiln','quarry']);
function dearDistrict(dear,arch){const d=dear>=DEAR_DISTRICT[1]?'market':dear>=DEAR_DISTRICT[0]?'artisan':'residential';return d==='market'&&DISTRICT_WORKS.has(arch)?'artisan':d;}
function tickGrowthFabric(s){`,
  },
  {
    why: "A town's houses were rebuilt finer as it grew round them only within a third of its reach of its middle, so Lisbon in 1550 kept two-thirds of the houses within its walls as one-storey cots, on ground as dear as its stone houses stood on (a lot is built when it is the town's cheap edge, and its rent rises as the town grows past it). The town as it stands has rebuilt its older houses to what the rent of their ground now pays for, and names each lot's quarter by the custom its ground now draws.",
    find: `  // the town as it stands: older buildings in the heart have been rebuilt finer
  for(const b of liveB())if(!isVil&&!early&&!b.inst&&b.epoch<=E-3&&dist2d(b.x,b.z,C.x,C.z)<Rmax*0.35&&b.tier<2){
    b.tier++;const a=ARCH[b.arch];b.h=a[2]*(0.8+b.tier*0.25);}`,
    replace: `  // the town as it stands: its older houses rebuilt finer where the rent of their ground has come to pay for more storeys, and each lot's quarter the custom its ground now draws
  if(!isVil){dearAgain();for(const b of liveB()){if(b.inst)continue;const T=early?0:Math.min(era<1200?1:2,dearTier(dearOf(b)));
    if(b.epoch<=E-3&&b.tier<T){b.tier=T;const a=ARCH[b.arch];b.h=a[2]*(0.8+b.tier*0.25);}
    if(b.district==='market'||b.district==='artisan'||b.district==='residential')b.district=districtOf(b,b.arch);}}`,
  },
  {
    why: "The layout's builders put up each house to the rent of its ground (dearTier), not to its distance from the town's middle.",
    find: 'let t=e<=1?1:0;if(!isVil&&c.d<Rmax*0.22)t=2;',
    replace: 'let t=isVil?(e<=1?1:0):dearTier(dearOf(c)); // to the rent of its ground in a town; in a village, the old farms stand two storeys',
  },
  {
    why: "A lot's quarter is the custom its ground draws (districtOf), not its distance from the town's middle, in the plan surveyed and in the house built.",
    find: "c.d<Rmax*0.25?'market':c.d<Rmax*0.5?'artisan':'residential'",
    replace: 'districtOf(c,arch)',
    count: 2,
  },
  {
    why: "In the living town a house is raised to three storeys where the rent of its ground pays for them (dearTier), as the layout builds, not within two-fifths of the town's reach of its middle.",
    find: "const pending=globalThis.GROWTH_PENDING_SURVEY||(typeof fabricPendingSurvey==='function'?fabricPendingSurvey():fabricPending),core=(s.extentR||s.radius||100)*0.4,ups=s.buildings.filter(",
    replace: "const pending=globalThis.GROWTH_PENDING_SURVEY||(typeof fabricPendingSurvey==='function'?fabricPendingSurvey():fabricPending),dear=dearReader(s),ups=s.buildings.filter(",
  },
  {
    why: 'Its cap.',
    find: "b.tier<Math.min(tierCap(),b.inst||s.kind!=='village'&&dist2d(b.x,b.z,s.pos.x,s.pos.z)<core?2:1));",
    replace: 'b.tier<Math.min(tierCap(),b.inst?2:Math.max(1,dearTier(dear(b.x,b.z)))));',
  },
  {
    why: "A port's water wanted no hands but where the place was named for it (a fishing or port role, two openings each in a capital's nineteen thousand), so Lisbon in 1550 stood with no fisher and no boatman, and its catch went to its lord unlanded. The catch of a place's fishing ground (s.res.fish a day, sold by its fishers and boatmen, PRODUCE) keeps as many of its folk as it would feed, and the freight its boats wanted hands for keeps more; a family arriving hears of a water opening as often as the water keeps folk there.",
    find: 'function tradesOf(s){',
    replace: `const OPENINGS_HEARD=4; // the openings a family arriving hears of, and weighs (seedHousehold)
/* The share of a place's folk its water keeps, and of them the boats' part: the catch of its fishing ground, at what feeds a
   head at the realm's base prices, its boats' masters one to two netsmen; and, once it has a year's record, the freight
   its boats wanted hands for. No place lives wholly by its water: its own bread, building and wants keep the rest. */
function waterWork(s){const head=NEED.grain*GOODBASE.grain+NEED.fish*GOODBASE.fish,fed=(s.res?.fish||0)*0.8*GOODBASE.fish/head,freight=(s._job?.boatman?.want||0)/Math.max(1e-6,foodYr()),all=fed+freight;
  return {share:clamp(all/Math.max(1,s.pop||0),0,0.6),boat:all>0?(fed/3+freight)/all:0};}
function tradesOf(s){`,
  },
  {
    why: 'Its openings.',
    find: '  s._trades=t;s._tradeT=day()+360;return t;}',
    replace: `  if(!waysOf(s)){const w=waterWork(s); // the water about the place wants hands: heard of by a family weighing its openings as often as the water keeps folk here
    if(w.share>0){const p=1-Math.pow(1-w.share,1/OPENINGS_HEARD),n=Math.round(t.length*p/(1-p)),nb=Math.round(n*w.boat);for(let k=0;k<n;k++)t.push(k<nb?'boatman':'fisher');}}
  s._trades=t;s._tradeT=day()+360;return t;}`,
  },
  {
    why: 'A family hears of OPENINGS_HEARD openings.',
    find: 'for(let k=0;k<3;k++){const t=TL[Math.floor(frand()*TL.length)]',
    replace: 'for(let k=1;k<OPENINGS_HEARD;k++){const t=TL[Math.floor(frand()*TL.length)]',
  },
  // Speed: passes whose cost grew with the square of a great place, each leaving every result as it was.
  // (CRAFT_ROOM_SCAN passages superseded in furlong-kingdom-annals 24434fc by CRAFT_ROOM_BATCH + GPU_SIM.getCraftRecruit.)
  {
    why: "A household weighing a move counted its members among every soul of its place, once for each household: most of a month's end in a capital. While households weigh moving, a place's households are drawn up once, and again only when someone has moved.",
    find: "function hhMembers(s,h){return (s.folk||[]).filter(p=>!p.dead&&householdHead(p)===h);}",
    replace: "let HH_MEMBERS_SCOPE=null; // while heads weigh moving, each town's households drawn up once per state of its folk (any move redraws them)\nfunction hhMembers(s,h){const M=HH_MEMBERS_SCOPE;if(M){const f=s.folk||[],rev=W._folkRevision||0;let I=M.get(s);if(!I||I.rev!==rev||I.folk!==f||I.n!==f.length){I={rev,folk:f,n:f.length,by:new Map()};for(const p of f)if(!p.dead){const k=householdHead(p),L=I.by.get(k);if(L)L.push(p);else I.by.set(k,[p]);}M.set(s,I);}return (I.by.get(h)||[]).slice();}return (s.folk||[]).filter(p=>!p.dead&&householdHead(p)===h);}",
  },
  {
    why: "Each household weighing a move read the land values of its own place and of every place it might go, and each reading laid out the whole place's buildings and streets afresh. While households weigh moving nothing is built or pulled down: a place's values are read once, and again only when someone has moved.",
    find: "function lvField(s){",
    replace: "let LV_SCOPE=null; // while heads weigh moving and nothing is built or pulled down, each town's land values once per state of its folk\nfunction lvField(s){",
  },
  {
    why: "Its reading.",
    find: "const query=QUERY_LAND_VALUES;if(query?.has(s))return query.get(s);if(!lvNative())return lvCold(s);",
    replace: "const query=QUERY_LAND_VALUES;if(query?.has(s))return query.get(s);const SC=!query&&LV_SCOPE,sc=SC&&SC.get(s);if(sc&&sc.rev===(W._folkRevision||0)&&sc.pop===s.pop&&sc.n===s.buildings.length&&sc.y===year())return sc.value;if(!lvNative())return lvCold(s);",
  },
  {
    why: "Its keeping.",
    find: "if(query)query.set(s,value);else if(Object.isExtensible(s)){LV_BASES.set(s,{key:I.key,base,meta,walls,fear,value});s._lvf=value;if(gpuReady)GPU_SIM.recordLvFast(s,value);}return value;}",
    replace: "if(query)query.set(s,value);else if(Object.isExtensible(s)){LV_BASES.set(s,{key:I.key,base,meta,walls,fear,value});s._lvf=value;if(gpuReady)GPU_SIM.recordLvFast(s,value);}if(SC)SC.set(s,{rev:W._folkRevision||0,pop:s.pop,n:s.buildings.length,y:year(),value});return value;}",
  },
  {
    why: "The households short of bread at a month's end, weighing a move.",
    find: "for(const h of heads)if(h.gn!==undefined&&!h.dead&&(h._fill??1)<1&&!((h.w||0)>0))familyMove(s,si,h,W.settlements);}",
    replace: "const M0=HH_MEMBERS_SCOPE,L0=LV_SCOPE;HH_MEMBERS_SCOPE=new Map();LV_SCOPE=new Map();try{for(const h of heads)if(h.gn!==undefined&&!h.dead&&(h._fill??1)<1&&!((h.w||0)>0))familyMove(s,si,h,W.settlements);}finally{HH_MEMBERS_SCOPE=M0;LV_SCOPE=L0;}}",
  },
  {
    why: "The households weighing a move at the year's turn.",
    find: "if(!W.prehistory||AD()>=W.startAD)for(const h of heads)familyMove(s,si,h,Ss);",
    replace: "if(!W.prehistory||AD()>=W.startAD){const M0=HH_MEMBERS_SCOPE,L0=LV_SCOPE;HH_MEMBERS_SCOPE=new Map();LV_SCOPE=new Map();try{for(const h of heads)familyMove(s,si,h,Ss);}finally{HH_MEMBERS_SCOPE=M0;LV_SCOPE=L0;}}",
  },
  {
    why: "Neighbours giving bread to the hungry each asked whether any grain was for sale, summing every seller's stock: nothing but a purchase changes it, so it is asked again only after one.",
    find: "if(avail(s,'grain',pg2)>0)for(const pl of plan){const h=pl.h;if(h.gn===undefined||!(short>0.5)||!(avail(s,'grain',pg2)>0))continue;",
    replace: "let av=avail(s,'grain',pg2);if(av>0)for(const pl of plan){const h=pl.h;if(h.gn===undefined||!(short>0.5))continue;if(av===null)av=avail(s,'grain',pg2);if(!(av>0))continue;",
  },
  {
    why: "Its purchase.",
    find: "purchase(s,'grain',h,give/Math.max(1e-6,pg2));const got=purchase.got;giveFood(s,'grain',got,h);short-=got;",
    replace: "purchase(s,'grain',h,give/Math.max(1e-6,pg2));av=null;const got=purchase.got;giveFood(s,'grain',got,h);short-=got;",
  },
  {
    why: "Whether a place's builders had worked today asked of every head of household first whether he held an office, a post or a place elsewhere, and only then whether he was a builder who had worked: asked the other way round, the same answer at a fraction of the cost, for every bill of a day's carting.",
    find: "for(const h of householdsOf(s)){const p=h.head;if(p&&!p.dead&&!p.role&&!p.outlawCampId&&(typeof awayNow!=='function'||!awayNow(p))&&(typeof institutionalJobHeld!=='function'||!institutionalJobHeld(p))&&(p.tr==='mason'||p.tr==='carpenter'||p.tr==='thatcher')&&(DAILY_LABOUR.used.get(p.id)||0)>1e-9)return true;}return false;}",
    replace: "for(const h of householdsOf(s)){const p=h.head;if(p&&(p.tr==='mason'||p.tr==='carpenter'||p.tr==='thatcher')&&(DAILY_LABOUR.used.get(p.id)||0)>1e-9&&!p.dead&&!p.role&&!p.outlawCampId&&(typeof awayNow!=='function'||!awayNow(p))&&(typeof institutionalJobHeld!=='function'||!institutionalJobHeld(p)))return true;}return false;}",
  },
  {
    why: "Building work asked whether the place's builders were spent for every bill, though the answer is used only when its builders are first found, or when it has none of its own: asked only then.",
    find: "const active=typeof dailyLabourActive==='function'&&dailyLabourActive(),exhausted=active&&typeof dailyLabourExhaustedBuilders==='function'&&dailyLabourExhaustedBuilders(s);",
    replace: "const active=typeof dailyLabourActive==='function'&&dailyLabourActive();let spent;const exhausted=()=>spent??(spent=active&&typeof dailyLabourExhaustedBuilders==='function'&&dailyLabourExhaustedBuilders(s));",
  },
  {
    why: "Its use.",
    find: "const want=()=>{if(exhausted)return;",
    replace: "const want=()=>{if(exhausted())return;",
  },
  {
    why: "Its other use.",
    find: "const own=B.length>0||exhausted;",
    replace: "const own=B.length>0||exhausted();",
  },
  // (vacancyRefitters/vacancyRefitter superseded in furlong-kingdom-annals e9bf276 by hoisted sorted tradeHeads in tickGrowthVacancy.)
  {
    why: "While tickGrowthVacancy runs nothing is built or pulled down, so the town's land values are read once.",
    find: "for(const b of homes){if(b.hh?.length){b._vacSince=null;b._vac=0;continue;}",
    replace: "const L0=LV_SCOPE;LV_SCOPE=new Map();try{for(const b of homes){if(b.hh?.length){b._vacSince=null;b._vac=0;continue;}",
  },
  {
    why: "The pass's end.",
    find: "(s._falling||(s._falling=[])).push(b);}\n  }\n}",
    replace: "(s._falling||(s._falling=[])).push(b);}\n  }}finally{LV_SCOPE=L0;} // nothing is built or pulled down while empty homes are weighed: the town's land values hold\n}",
  },
  {
    why: "Whether two outlines meet (a citadel's ground against every building, place, wall and work of the realm) tested every edge of the one against every edge of the other however far apart they lay: a citadel planned in a capital spent seconds on it when proposed and much of each day it stood planned. Outlines whose boxes are a metre apart on either axis hold no corner of each other and meet nowhere within a centimetre, so their boxes are tested first.",
    find: "function graveyardPolygonsOverlap(A,B){if(!A?.length||!B?.length)return false;",
    replace: "function outlinesApart(A,B){let ax0=Infinity,ax1=-Infinity,az0=Infinity,az1=-Infinity,bx0=Infinity,bx1=-Infinity,bz0=Infinity,bz1=-Infinity;for(const p of A){if(!Number.isFinite(p.x)||!Number.isFinite(p.z))return false;if(p.x<ax0)ax0=p.x;if(p.x>ax1)ax1=p.x;if(p.z<az0)az0=p.z;if(p.z>az1)az1=p.z;}for(const p of B){if(!Number.isFinite(p.x)||!Number.isFinite(p.z))return false;if(p.x<bx0)bx0=p.x;if(p.x>bx1)bx1=p.x;if(p.z<bz0)bz0=p.z;if(p.z>bz1)bz1=p.z;}return ax0>bx1+1||bx0>ax1+1||az0>bz1+1||bz0>az1+1;} // boxes more than a metre apart (a coordinate that is not a number never proves it)\nfunction graveyardPolygonsOverlap(A,B){if(!A?.length||!B?.length)return false;if(outlinesApart(A,B))return false;",
  },
  {
    why: "The same for a street against a citadel's ground.",
    find: "function citadelStreetHit(st,polys){return st.pts.some(",
    replace: "function citadelStreetHit(st,polys){if(st.pts.length&&polys.every(P=>!P.length||outlinesApart(st.pts,P)))return false;return st.pts.some(",
  },
  // A fault found living a great port forward for years.
  {
    why: "The balances a good's town stock lies in, for a roundoff bound that grows with the steps its pools were dealt in.",
    find: "function commodityTownTotal(K,g){return K.total(g)+(g==='timber'?K.total('char'):0);}",
    replace: "function commodityTownTotal(K,g){return K.total(g)+(g==='timber'?K.total('char'):0);}\nfunction commodityTownTerms(K,g){let n=0;for(const good of g==='timber'?['timber','char']:[g])for(const _ of K.entries({good}))n++;return n;} // the balances its stock here lies in",
  },
  {
    why: "A pool of unassigned stock dealt out in shares (a day's catch among a great port's 518 fishers) is a running balance drawn once per share, each draw rounding; the last share found it ~1e-13 short, past a bound of 32 roundings of the town total. Count the terms the stock is split into, as the ledger's own roundoff does; the bound only widens, so nothing changes where it held.",
    find: "const have=rows.reduce((n,r)=>n+r.qty,0);if(have<d&&have+Number.EPSILON*Math.max(have,d,value,old,commodityTownTotal(K,source))*32<d)",
    replace: "const have=rows.reduce((n,r)=>n+r.qty,0);if(have<d&&have+Number.EPSILON*Math.max(have,d,value,old,commodityTownTotal(K,source))*Math.max(4,commodityTownTerms(K,source)+1)*8<d)",
  },
  {
    why: "A building was as many openings as it has callings (a burgher house five: merchant, tailor, weaver, shoemaker and glover; a shop five), and a town's general callings (its carpenters, masons, coopers, carters, thatchers) one opening each whatever its size. A family founded in a town heard almost only of a burgher's or a shopkeeper's callings: Angra's 630 buildings offered 485 openings to a merchant and one to a carpenter, Lisbon's 5,011 offered 3,774 and one. Lisbon was founded with 1,490 merchants, 992 weavers and three masons, its few carpenters, thatchers, millers and cooks earning ten to forty times a weaver's living, and in its first year Angra lost nearly half its people to its villages and Lisbon a fifth. A building is one opening, its callings taking it in turn; and every village's worth of a town's homes (48, the houses a village is founded with) keeps a round of the general callings, as a village keeps its own. Its tillers and its cook stay as many as its fields and its inns keep.",
    find: 'function locFeature(s){',
    replace: `const TOWN_HOMES=new Set(['house','longhouse','burgher','cot']),TOWN_HOMES_ROUND=48; // a town's homes, and how many of them keep a round of its general callings
const TOWN_CALLINGS=['carpenter','mason','cooper','potter','weaver','butcher','carter','thatcher','roper','bowyer','fletcher','salter','wheelwright','hunter']; // the general callings a town's homes keep, round by round
function locFeature(s){`,
  },
  {
    why: 'A building is one opening (the entry above).',
    find: "for(const b of s.buildings||[])if(b.state!=='ruin'){const x=ARCH_TRADE[b.arch];if(x)t.push(...x);}",
    replace: "const turn={};let homes=0;for(const b of s.buildings||[])if(b.state!=='ruin'){const x=ARCH_TRADE[b.arch];if(x){const k=turn[b.arch]=(turn[b.arch]||0)+1;t.push(x[k%x.length]);}if(TOWN_HOMES.has(b.arch))homes++;} // a building is one opening, its callings taking it in turn",
  },
  {
    why: "A round of a town's general callings for every village's worth of its homes (the entry above).",
    find: ":['carpenter','mason','cooper','potter','weaver','butcher','carter','thatcher','roper','bowyer','fletcher','salter','wheelwright','hunter','cook','ploughman','ploughman','herdsman']));",
    replace: ":['carpenter','mason','cooper','potter','weaver','butcher','carter','thatcher','roper','bowyer','fletcher','salter','wheelwright','hunter','cook','ploughman','ploughman','herdsman']));if(!waysOf(s)&&s.kind!=='village')for(let k=Math.round(homes/TOWN_HOMES_ROUND)-1;k>0;k--)t.push(...TOWN_CALLINGS);",
  },
  {
    why: "What a calling earns in a place is reckoned once a year, its earnings and unmet custom shared among the households that followed it then; a household that moved in afterwards was not counted among them till the next reckoning, nor one that left no longer counted. All year every broke weaver of a seat read the same 54 a head in a market town whose unmet custom would keep two of them, and went: a year after Angra was founded and lived, its seat still lost a household every other day, 1,798 people falling to 1,353. A household that takes its calling elsewhere shares the openings it read from the day it goes, and those it left share what it earned no longer.",
    find: 'function familyMove(s,si,h,Ss){',
    replace: `function jobMoved(s,o,tr,inc){ // a household takes its calling from s to o: counted among o's, and no longer among s's with what it earned, till the year's reckoning counts them again
  if(!tr)return;const a=s._job&&s._job[tr];if(a&&a.n>0){a.n--;a.sum=Math.max(0,a.sum-Math.max(0,inc||0));}
  if(o._job){const b=o._job[tr]||(o._job[tr]={sum:0,n:0,fill:1});b.n++;}}
function familyMove(s,si,h,Ss){`,
  },
  {
    why: 'Counted where it goes from the day it goes (the entry above).',
    find: 'h._movedY=year();householdAccount(h).movingTo=best;',
    replace: 'h._movedY=year();householdAccount(h).movingTo=best;jobMoved(s,o,h.tr,A&&A.assets._incY);',
  },
  {
    why: 'When a town outgrows an earlier wall circuit, stamping freestanding streetless tier-2 wallhouse ribbons every 10.5 m along abandoned outer arcs (or turning uncrossed outer arcs into circular ring roads via rr()<0.4) builds artificial perimeter rings with no streets and no rendered wall behind them. Only convert an abandoned inner curtain stretch into a wallst street along the built span actually crossed by >= 3 streets, and let normal street-and-lot growth absorb the cleared ground.',
    find:
      '    for(const r of runs){\n' +
      "      const cross=s.streets.filter(st=>!st.hidden&&!st.gone&&st.kind!=='edge'&&st.pts.some((u,i)=>i>0&&r.some((p,j)=>j>0&&segSegDist(r[j-1],p,st.pts[i-1],u)<1))).length;\n" +
      "      if((cross>=3||rr()<0.4)&&!pathHitsBldg(smoothPath(r,1),HW*1.1)){if(addStreet(smoothPath(r,1),HW*1.1,'wallst'))street++;continue;}\n" +
      '      s.relicWalls.push(r.map(p=>({x:p.x,z:p.z})));\n' +
      '      const q=resample(r,10.5);\n' +
      '      for(let i=1;i<q.length-1;i++){const p=q[i],dx=q[i+1].x-q[i-1].x,dz=q[i+1].z-q[i-1].z,L=Math.hypot(dx,dz)||1,ix=C.x-p.x,iz=C.z-p.z,il=Math.hypot(ix,iz)||1;\n' +
      '        const f={x:p.x+ix/il*1.2,z:p.z+iz/il*1.2,w:8.5+rr()*1.5,d:6.5,rot:-Math.atan2(dz,dx)};\n' +
      '        if(!fits(f,0.2))continue;\n' +
      "        place(rr()<0.3?'burgher':'house',2,f,'residential',1+rr()*0.25,{wallhouse:true,fx:ix/il,fz:iz/il});houses++;}\n" +
      '    }',
    replace:
      '    for(const r of runs){\n' +
      "      const hitIdx=[];for(let j=1;j<r.length;j++){if(s.streets.some(st=>!st.hidden&&!st.gone&&st.kind!=='edge'&&st.pts.some((u,i)=>i>0&&segSegDist(r[j-1],r[j],st.pts[i-1],u)<1)))hitIdx.push(j);}\n" +
      "      const cross=s.streets.filter(st=>!st.hidden&&!st.gone&&st.kind!=='edge'&&st.pts.some((u,i)=>i>0&&r.some((p,j)=>j>0&&segSegDist(r[j-1],p,st.pts[i-1],u)<1))).length;\n" +
      "      if(cross>=3&&hitIdx.length>=2){const span=r.slice(Math.max(0,hitIdx[0]-1),Math.min(r.length,hitIdx[hitIdx.length-1]+1)),sm=smoothPath(span,1);if(sm.length>=3&&!pathHitsBldg(sm,HW*1.1)&&addStreet(sm,HW*1.1,'wallst'))street++;}\n" +
      '    }',
  },
  {
    why: 'Settlement siting must reject unbuildable cliff slopes (>= 0.34) and cramped gorge ledges (< 8 buildable cells in the surrounding 5x5 core) so a town center always stands on genuine buildable ground overlooking its harbor rather than collapsing in a narrow river gorge.',
    find:
      '    if(W.water[i]||W.h[i]<3||W.h[i]>260)return -1;\n',
    replace:
      '    if(W.water[i]||W.h[i]<3||W.h[i]>260||slopeAt(cx,cz)>=0.34)return -1;\n',
  },
  {
    why: 'Require at least 8 dry buildable cells (< 0.32 slope) in the 5x5 box around a settlement site so towns never pin onto isolated 1-cell gorge shelves.',
    find: '    let flat=0;for(let dz=-2;dz<=2;dz++)for(let dx=-2;dx<=2;dx++)if(inB(cx+dx,cz+dz)&&slopeAt(cx+dx,cz+dz)<0.15&&!W.water[cIdx(cx+dx,cz+dz)])flat++;',
    replace: '    let flat=0,dry=0;for(let dz=-2;dz<=2;dz++)for(let dx=-2;dx<=2;dx++)if(inB(cx+dx,cz+dz)&&!W.water[cIdx(cx+dx,cz+dz)]){const sl=slopeAt(cx+dx,cz+dz);if(sl<0.32)dry++;if(sl<0.15)flat++;}\n    if(dry<8)return -1;',
  },
  {
    why: 'A real-map historic site proximity bonus must never override score(cx,cz) < 0 (water, low strand, or unbuildable cliff); previously adding +174 to -1 founded Porto inside the Douro River with only 5 buildings for 3,177 people.',
    find:
      '  for(let cz=4;cz<GRID-4;cz+=2)for(let cx=4;cx<GRID-4;cx+=2){let s=score(cx,cz);\n' +
      "    if(RSITES.length){const x=cellX(cx),z=cellZ(cz);for(const q of RSITES){const d=dist2d(x,z,q.x,q.z);if(d<CELL*2.2)s+=14+q.w*16;}} // where the region's towns really stood\n" +
      '    if(s>20)cand.push({cx,cz,s});}',
    replace:
      '  for(let cz=4;cz<GRID-4;cz+=2)for(let cx=4;cx<GRID-4;cx+=2){let s=score(cx,cz);if(s<0)continue;\n' +
      "    if(RSITES.length){const x=cellX(cx),z=cellZ(cz);for(const q of RSITES){const d=dist2d(x,z,q.x,q.z);if(d<CELL*2.2)s+=14+q.w*16;}} // where the region's towns really stood\n" +
      '    if(s>20)cand.push({cx,cz,s});}\n' +
      '  if(RSITES.length&&!cand.some(c=>dist2d(cellX(c.cx),cellZ(c.cz),RSITES[0].x,RSITES[0].z)<CELL*2.2)){let near=null,nd=CELL*3.9;for(let cz=4;cz<GRID-4;cz+=2)for(let cx=4;cx<GRID-4;cx+=2){const s0=score(cx,cz);if(s0<0)continue;const d=dist2d(cellX(cx),cellZ(cz),RSITES[0].x,RSITES[0].z);if(d<nd){nd=d;near={cx,cz,s:s0};}}if(near){const hit=cand.find(c=>c.cx===near.cx&&c.cz===near.cz);if(hit)hit.s+=14+RSITES[0].w*16;else cand.push({cx:near.cx,cz:near.cz,s:near.s+14+RSITES[0].w*16});}}',
  },
  {
    why: 'Open town squares (forums, plazas, largos in s.places) are paved public space bridging all streets that enter them; previously streetGraph skipped kind===\'edge\' so when kings\' roads exited toward a waterfront (as at Porto on the Douro), every Roman grid street on the landward side of the forum stayed disconnected from root and received zero buildings.',
    find: '  let root=-1,bd=90;for(let i=0;i<N.length;i++)if(!N[i].st.castlePath){const d=dist2d(N[i].x,N[i].z,s.pos.x,s.pos.z);if(d<bd&&accessClear(s.pos,N[i])){root=i;bd=d;}}',
    replace:
      '  for(const pl of s.places||[]){const pr=(Array.isArray(pl.r)?Math.max(...pl.r):Number(pl.r)||0)+12;if(!(pr>12))continue;const ring=[];let hub=-1,hd=1e9;for(let i=0;i<N.length;i++){if(N[i].st.castlePath)continue;const d=dist2d(N[i].x,N[i].z,pl.x,pl.z);if(d<=pr&&accessClear(pl,N[i])){ring.push(i);if(d<hd){hd=d;hub=i;}}}if(hub>=0)for(const ri of ring)if(ri!==hub)link(hub,ri);} // an open square joins the streets that enter it\n' +
      '  let root=-1,bd=90;for(let i=0;i<N.length;i++)if(!N[i].st.castlePath){const d=dist2d(N[i].x,N[i].z,s.pos.x,s.pos.z);if(d<bd&&accessClear(s.pos,N[i])){root=i;bd=d;}}',
  },
  {
    why: 'buildRoads previously built only a bare N-1 spanning tree, so a coastal or river-gorge capital (like Porto on the Douro) could end up with all of its king\'s roads exiting toward the river while nearby inland towns on the same landmass (Massarelos, Cedofeita across the Rio da Vila) connected only to each other, leaving the capital walled off behind a small stream with no bridged landward highway. Ensure the capital connects by bridged king\'s roads to its nearest same-landmass neighbors in uncovered exit directions (up to 4 direct spokes).',
    find:
      '    connected.push(i);\n' +
      '  }\n' +
      '  // settlement-graph routing (BFS), route(a,b) => polyline',
    replace:
      '    connected.push(i);\n' +
      '  }\n' +
      '  {const cap=W.settlements[0],c0=compOf(cap),linked=new Set([0]),dirs=[];\n' +
      '    const dirOf=r=>{const p=r.a===0?r.path:[...r.path].reverse(),q=p[Math.min(p.length-1,12)]||p[p.length-1],L=dist2d(q.x,q.z,cap.pos.x,cap.pos.z)||1;return [(q.x-cap.pos.x)/L,(q.z-cap.pos.z)/L];};\n' +
      '    for(const r of W.roads)if(r.a===0||r.b===0){linked.add(r.a===0?r.b:r.a);dirs.push(dirOf(r));}\n' +
      '    const extra=W.settlements.map((s,i)=>({s,i,d:dist2d(s.pos.x,s.pos.z,cap.pos.x,cap.pos.z)})).filter(o=>o.i>0&&!linked.has(o.i)&&compOf(o.s)===c0&&o.d<3200).sort((x,y)=>x.d-y.d);\n' +
      '    for(const o of extra){if(dirs.length>=4)break;const L=o.d||1,dx=(o.s.pos.x-cap.pos.x)/L,dz=(o.s.pos.z-cap.pos.z)/L;\n' +
      '      if(dirs.some(([rx,rz])=>rx*dx+rz*dz>0.5))continue;\n' +
      '      const cells=roadAstar(cIdx(o.s.cx,o.s.cz),cIdx(cap.cx,cap.cz));if(!cells)continue;\n' +
      '      const raw=cells.map(c=>({x:cellX(c%GRID),z:cellZ((c/GRID)|0)})),path=resample(smoothPath(resample(raw,9),14),8);\n' +
      '      for(const c of cells)if(!W.water[c])W.roadCells[c]=1;\n' +
      '      const nr={a:o.i,b:0,path,len:polyLen(path)};W.roads.push(nr);linked.add(o.i);dirs.push(dirOf(nr));}}\n' +
      '  // settlement-graph routing (BFS), route(a,b) => polyline',
  },
]);

// Staged upstream simulation changes ready to copy back into Castle and Commons' index.html and to promote into
// BOARD_UPSTREAM on the next `vendor-castle-and-commons.mjs --retune` + full board rebake. Every passage is pure
// Castle and Commons code (zero host-specific globals, zero PRNG perturbation when not called), applies cleanly to
// both the untuned upstream source and the tuned assets/board/game.js, and is kept word for word in
// assets/board/runtime.js until then (`unmirrored` says what of a passage is not, and why).
export const BOARD_UPSTREAM_PENDING = Object.freeze([
  {
    id: 'find-person-armies',
    runtimeHook: 'findPerson',
    runtimeShim: 'buildArmySoldierInspect',
    unmirrored: 'The whole passage: it is one line of findPerson, which is the program\'s. runtime.js only makes a card of its own for a soldier findPerson misses (buildArmySoldierInspect, with its own rule for his home); every other asking after a soldier (property, tenure, kin) still finds no one.',
    why: 'findPerson missed levied householders and hired sell-swords serving in W.armies (referenceTarget had a one-off fallback, while property, tenure, tree, and inspector lookups calling findPerson returned null). Search living hosts before returning null.',
    find: "const t=(W.travellers||[]).find(x=>x.p.id===id);if(t)return {p:t.p,s:W.settlements[t.to],t};return null;}",
    replace:
      "const t=(W.travellers||[]).find(x=>x.p.id===id);if(t)return {p:t.p,s:W.settlements[t.to],t};\n" +
      "  for(const a of W.armies||[])if(!a.gone){const p=(a.men||[]).find(x=>x.id===id);if(p){const s=W.settlements[p.home]||W.settlements[p.si]||W.settlements[a.at];if(s)return {p,s,a};}}\n" +
      "  return null;}",
  },
  {
    id: 'opening-market-listing',
    runtimeHook: 'openingMarketListing',
    runtimeShim: 'ensureOpeningMarketListing',
    why: 'On opening day before the first daily market tick runs (while !s.storage), settlements hold genuine s.stores surplus (spareOf > 0) with zero seller lots listed on mkt(s, g), starving opening-day caravans, barges, and coasters. List real spare surplus under living local folk without minting goods.',
    find: "function avail(s,g,p){if(typeof GPU_SIM!=='undefined'&&GPU_SIM.liveActive&&commodityActive(s)&&!BEASTS.includes(g)){const gv=GPU_SIM.liveAvail(s,g,p);if(gv>=0)return gv;}const L=mkt(s,g),R=s.rsv&&s.rsv[g];let a=0;for(const[w,v]of L.ownedEntries())if(!(R&&R.get(w)>p))a+=forSale(w,v,g);return a;}",
    replace:
      "function avail(s,g,p){if(typeof GPU_SIM!=='undefined'&&GPU_SIM.liveActive&&commodityActive(s)&&!BEASTS.includes(g)){const gv=GPU_SIM.liveAvail(s,g,p);if(gv>=0)return gv;}const L=mkt(s,g),R=s.rsv&&s.rsv[g];let a=0;for(const[w,v]of L.ownedEntries())if(!(R&&R.get(w)>p))a+=forSale(w,v,g);return a;}\n" +
      'function openingMarketListing(s){ // list genuine opening-day s.stores surplus under living folk before the first daily market tick (zero goods minted)\n' +
      '  if(!s||s.storage||!s.stores)return;const now=day(),folk=Array.isArray(s.folk)?s.folk:[];\n' +
      '  const open=p=>p&&!p.dead&&!(p.away&&now<(p.away.until??0));\n' +
      "  const sellers=folk.filter(p=>open(p)&&(p.tr==='merchant'||p.tr==='trader'||p.tr==='chandler'||p.tr==='spicer'||p.tr==='farmer'||p.tr==='peasant'||p.tr==='weaver'||p.tr==='smith'));\n" +
      '  const pool=sellers.length?sellers:folk.filter(open);if(!pool.length)return;\n' +
      '  let idx=0;\n' +
      '  for(const g of GOODS){\n' +
      '    if(avail(s,g,price(s,g)*1.5)>=3)continue;\n' +
      '    const raw=Math.max(0,Number(s.stores[g])||0),sp=typeof spareOf===\'function\'?Math.max(0,Number(spareOf(s,g))||0):raw,qty=Math.min(raw*0.65,sp);\n' +
      '    if(qty<3)continue;\n' +
      '    offer(s,g,pool[(idx++)%pool.length],qty,price(s,g)*0.9);\n' +
      '  }\n' +
      '}',
  },
  {
    id: 'opening-trade-backdate',
    runtimeHook: 'openingTradeBackdate',
    runtimeShim: 'openingTradeSpreadFrac',
    unmirrored: 'tickTrade(opts) and its openingSpread: runtime.js never asks tickTrade for an opening spread; it sends its own opening traffic (tryDispatchRoute in ensureMaritimeWorldRoutes), which has no passage here.',
    why: 'Opening-day trade dispatches (Day 0 or forced opening pass) start all caravans, barges, and coasters stacked at departDay === now on their origin gates. Provide deterministic openingTradeBackdate(mode, i, now, force) and optional openingSpread handling in tickTrade without altering normal daily ticks.',
    find: 'function tickTrade(){\n  const S=W.settlements,',
    replace:
      'function openingTradeBackdate(mode,i=0,now=day(),force=false){ // deterministic en-route spread on opening day so traffic is not stacked at the gates\n' +
      '  if(!(force||now<=0.01))return 0;\n' +
      "  if(mode==='sea')return 0.16+((i*0.21)%0.62);\n" +
      "  if(mode==='river')return 0.20+((i*0.27)%0.56);\n" +
      "  if(mode==='cart-coach')return 0.15+((i*0.17)%0.55);\n" +
      '  return 0.18+((i*0.19)%0.58);\n' +
      '}\n' +
      'function tickTrade(opts){\n' +
      '  const openingSpread=!!(opts&&opts.openingSpread);let openingIdx=0;\n' +
      '  const S=W.settlements,',
  },
  {
    id: 'opening-trade-spread-dispatch',
    runtimeHook: 'openingTradeBackdate',
    runtimeShim: 'openingTradeSpreadFrac',
    unmirrored: 'The whole passage: it is tickTrade\'s own dispatch, which runtime.js does not call with an opening spread (see opening-trade-backdate).',
    why: 'Apply openingTradeBackdate when tickTrade({ openingSpread: true }) runs on opening day; ordinary simTick() calls pass no opts so departDay stays day() bit-for-bit.',
    find: "const c={origin:oi,dest:di,good:g,qty:bq,value:bq*price(d,g),poly:b.mode==='cart'?b.leg.poly:null,len:b.len,departDay:day(),arriveDay:day()+b.days,robbed:false,sea,unit:b.unit};",
    replace:
      "const spread=openingSpread?openingTradeBackdate(b.mode,openingIdx++,day(),true):0,d0=day()-spread*b.days,c={origin:oi,dest:di,good:g,qty:bq,value:bq*price(d,g),poly:b.mode==='cart'?b.leg.poly:null,len:b.len,departDay:d0,arriveDay:d0+b.days,robbed:false,sea,unit:b.unit};",
  },
  {
    id: 'river-economic-corridors',
    runtimeHook: 'riverEconomicCorridors',
    runtimeShim: 'buildRiverEconomicCorridors',
    why: 'Local river fishing and ferry boats need navigable multi-endpoint economic corridors (settlement-to-settlement or settlement-to-estuary via sea-connected confluences), never isolated upland creeks or headwaters past the last settlement, and only along water a river barge (3 m in the beam) works at every station: half-width at least RIVER_BOAT_HW, the width the drawn river carries one. Derive navigable corridors from W.rivStrips, W.water, and W.settlements.',
    find: 'if(r&&r.len>400)W.riverPairs.push({a:i,b:j,route:r});\n  }\n  if(seed)seedFolk(); // every soul in every place, with a name, a family, a nature and a schooling\n}',
    replace:
      'if(r&&r.len>400)W.riverPairs.push({a:i,b:j,route:r});\n  }\n  if(seed)seedFolk(); // every soul in every place, with a name, a family, a nature and a schooling\n}\n' +
      'function riverEconomicCorridors(estuaryLabel){ // navigable multi-endpoint river legs (settlement <-> settlement or settlement <-> sea-connected estuary)\n' +
      '  const S=W.settlements||[],rivStrips=Array.isArray(W.rivStrips)?W.rivStrips:[];\n' +
      '  const distPt=(a,b)=>Math.hypot((b.x||0)-(a.x||0),(b.z||0)-(a.z||0));\n' +
      '  const RIVER_BOAT_HW=2.2; // the narrowest half-width a river barge (3 m in the beam) works, with room off either bank\n' +
      '  const hubSettlement=S.find(s=>s?.harbor)||S[0]||null,hubSi=hubSettlement?Math.max(0,S.indexOf(hubSettlement)):0;\n' +
      "  const hubName=String(hubSettlement?.name||W?.capital?.name||'Harbor'),estuaryName=estuaryLabel||`${hubName} Estuary`;\n" +
      '  const isNearSea=pt=>{\n' +
      "    if(!pt||!W.water||typeof toCell!=='function'||typeof inB!=='function'||typeof cIdx!=='function')return false;\n" +
      "    const cx0=toCell(pt.x),cz0=toCell(pt.z),rad=Math.max(1,Math.ceil(120/(typeof CELL==='number'&&CELL>0?CELL:40)));\n" +
      '    for(let dz=-rad;dz<=rad;dz++)for(let dx=-rad;dx<=rad;dx++){\n' +
      '      const cx=cx0+dx,cz=cz0+dz;if(!inB(cx,cz)||W.water[cIdx(cx,cz)]!==1)continue;\n' +
      '      if(Math.hypot(cellX(cx)-pt.x,cellZ(cz)-pt.z)<=120)return true;\n' +
      '    }\n' +
      '    return false;\n' +
      '  };\n' +
      '  const stripEndSea=rivStrips.map(q=>!q||q.canal||!Array.isArray(q.pts)||q.pts.length<4?[false,false]:[isNearSea(q.pts[0]),isNearSea(q.pts[q.pts.length-1])]);\n' +
      '  let seaChanged=true;\n' +
      '  for(let pass=0;pass<4&&seaChanged;pass++){\n' +
      '    seaChanged=false;\n' +
      '    for(let ri=0;ri<rivStrips.length;ri++){\n' +
      '      const q=rivStrips[ri];if(!q||q.canal||!Array.isArray(q.pts)||q.pts.length<4)continue;\n' +
      '      for(const endIdx of [0,1]){\n' +
      '        if(stripEndSea[ri][endIdx])continue;\n' +
      '        const endPt=endIdx===0?q.pts[0]:q.pts[q.pts.length-1];\n' +
      '        for(let rj=0;rj<rivStrips.length;rj++){\n' +
      '          if(rj===ri||(!stripEndSea[rj][0]&&!stripEndSea[rj][1]))continue;\n' +
      '          const o=rivStrips[rj];if(!o||o.canal||!Array.isArray(o.pts)||o.pts.length<4)continue;\n' +
      '          for(let k=0;k<o.pts.length;k++)if(distPt(endPt,o.pts[k])<=32){stripEndSea[ri][endIdx]=true;seaChanged=true;break;}\n' +
      '          if(stripEndSea[ri][endIdx])break;\n' +
      '        }\n' +
      '      }\n' +
      '    }\n' +
      '  }\n' +
      '  const corridors=[],validRiverIndices=new Set();\n' +
      '  for(let ri=0;ri<rivStrips.length;ri++){\n' +
      '    const q=rivStrips[ri];if(!q||q.canal||!Array.isArray(q.pts)||q.pts.length<4)continue;\n' +
      '    const pts=q.pts,cumLen=new Float64Array(pts.length),nav=pts.map((_,k)=>(q.hw?.[k]??RIVER_BOAT_HW)>=RIVER_BOAT_HW);\n' +
      '    for(let k=1;k<pts.length;k++)cumLen[k]=cumLen[k-1]+distPt(pts[k-1],pts[k]);\n' +
      '    const rawWaypoints=[];\n' +
      '    for(let si=0;si<S.length;si++){\n' +
      '      const s=S[si];if(!s?.pos)continue;\n' +
      '      const reachRadius=Math.max(Math.min(Number(s.extentR)||120,380),260);\n' +
      '      let bestK=-1,bestD=Infinity;\n' +
      '      for(let k=0;k<pts.length;k++){if(!nav[k])continue;const d=distPt(pts[k],s.pos);if(d<bestD){bestD=d;bestK=k;}}\n' +
      "      if(bestK>=0&&bestD<=reachRadius)rawWaypoints.push({kind:'settlement',si,name:String(s.name||`Place ${si+1}`),k:bestK,dist:bestD});\n" +
      '    }\n' +
      '    if(!rawWaypoints.length)continue;\n' +
      "    if(stripEndSea[ri][0]&&nav[0]&&!rawWaypoints.some(w=>distPt(pts[w.k],pts[0])<=140))rawWaypoints.push({kind:'estuary',si:-1,name:estuaryName,k:0,dist:0});\n" +
      "    if(stripEndSea[ri][1]&&nav[pts.length-1]&&!rawWaypoints.some(w=>distPt(pts[w.k],pts[pts.length-1])<=140))rawWaypoints.push({kind:'estuary',si:-1,name:estuaryName,k:pts.length-1,dist:0});\n" +
      '    rawWaypoints.sort((a,b)=>a.k-b.k||a.dist-b.dist);\n' +
      '    const waypoints=[];\n' +
      '    for(const wp of rawWaypoints){const prev=waypoints[waypoints.length-1];if(prev&&prev.si===wp.si&&prev.kind===wp.kind){if(wp.dist<prev.dist)waypoints[waypoints.length-1]=wp;continue;}waypoints.push(wp);}\n' +
      "    if(!waypoints.some(w=>w.kind==='settlement')||waypoints.length<2)continue;\n" +
      '    const addLeg=(wpA,wpB,legIdx)=>{\n' +
      "      if(!wpA||!wpB||wpA.k===wpB.k||(wpA.si>=0&&wpA.si===wpB.si)||(wpA.kind!=='settlement'&&wpB.kind!=='settlement'))return;\n" +
      '      const kLo=Math.min(wpA.k,wpB.k),kHi=Math.max(wpA.k,wpB.k);if(kHi-kLo<3)return;\n' +
      '      const segLen=cumLen[kHi]-cumLen[kLo];if(segLen<140)return;\n' +
      '      let hwSum=0;for(let k=kLo;k<=kHi;k++)hwSum+=q.hw?.[k]??2;\n' +
      '      const avgHw=hwSum/(kHi-kLo+1);for(let k=kLo;k<=kHi;k++)if(!nav[k])return;\n' +
      '      const slice=pts.slice(kLo,kHi+1).map(p=>({x:p.x,z:p.z})),fromWp=wpA.k<=wpB.k?wpA:wpB,toWp=wpA.k<=wpB.k?wpB:wpA;\n' +
      '      validRiverIndices.add(ri);\n' +
      '      corridors.push({ri,legIdx,key:`${ri}:${fromWp.si}>${toWp.si}:${kLo}-${kHi}`,pts:slice,totalLen:segLen,avgHw,fromWp,toWp});\n' +
      '    };\n' +
      '    let addedAny=false;\n' +
      '    for(let wi=0;wi+1<waypoints.length;wi++){const before=corridors.length;addLeg(waypoints[wi],waypoints[wi+1],wi);if(corridors.length>before)addedAny=true;}\n' +
      '    if(!addedAny)addLeg(waypoints[0],waypoints[waypoints.length-1],0);\n' +
      '  }\n' +
      '  corridors.sort((a,b)=>b.totalLen-a.totalLen||a.ri-b.ri||a.legIdx-b.legIdx);\n' +
      '  return {corridors,validRiverIndices,hubSi,estuaryName};\n' +
      '}',
  },
  {
    id: 'river-boat-cargo-transfer',
    runtimeHook: 'stepRiverBoatArrival',
    runtimeShim: 'advanceRiverBoatArrival',
    why: 'Local river shuttles (W.riverBoats) must prune sunk, ghost-piloted, or non-corridor craft, cap boat counts strictly by living riverside fishers/boatmen and corridors, and transfer real available cargo between endpoint settlements on leg arrival without minting goods or perturbing PRNG streams.',
    find: '  for(const r of W.roads)r.vol=(r.vol||0)*0.995;\n}',
    replace:
      '  for(const r of W.roads)r.vol=(r.vol||0)*0.995;\n}\n' +
      'function riverBoatHash(a,b=0,c=0){let h=(Math.imul(a|0,0x27d4eb2d)^Math.imul(b|0,0x165667b1)^Math.imul(c|0,0x9e3779b9))|0;h=Math.imul(h^(h>>>15),0x2c1b3c6d);h=Math.imul(h^(h>>>12),0x297a2d39);return (h^(h>>>15))>>>0;}\n' +
      'function riverBoatTargetCount(corridors){\n' +
      '  const S=W.settlements||[];let riverFolkCount=0,totalFishStore=0;\n' +
      '  for(const s of S){if(!s||!(s.riverside||s.river||s.harbor))continue;totalFishStore+=Math.max(0,Number(s.stores?.fish)||0);for(const p of s.folk||[])if(p&&!p.dead&&(p.tr===\'fisher\'||p.tr===\'boatman\'))riverFolkCount++;}\n' +
      '  return (riverFolkCount>=3&&Array.isArray(corridors)&&corridors.length>0)?Math.min(8,Math.max(1,Math.min(Math.floor(riverFolkCount/3),1+Math.floor(totalFishStore/45)))):0;\n' +
      '}\n' +
      'function pruneRiverBoats(validRiverIndices,targetCount){\n' +
      '  if(!Array.isArray(W.riverBoats))W.riverBoats=[];\n' +
      '  W.riverBoats=W.riverBoats.filter(b=>Boolean(b&&!b.sunk&&!(b.pilotId>=900000)&&validRiverIndices.has(b.riverIdx)&&b.from&&b.to&&!(b.si>=0&&b.destSi>=0&&b.si===b.destSi)));\n' +
      '  if(Number.isFinite(targetCount)&&W.riverBoats.length>Math.max(0,targetCount))W.riverBoats.length=Math.max(0,targetCount);\n' +
      '  return W.riverBoats;\n' +
      '}\n' +
      "const RIVER_PARCEL_GOODS=['fish','grain','wine','timber','salt','char','ore'];\n" +
      'function riverBoatParcel(si,idSalt,hubSi=0){\n' +
      "  const S=W.settlements||[],worldSeed=typeof SEED==='number'?SEED:1550,safeSi=si>=0&&si<S.length?si:hubSi,stores=S[safeSi]?.stores||{};\n" +
      "  if((Number(stores.fish)||0)>=2&&(idSalt%2===0))return {good:'fish',qty:Math.min(5,Math.max(2,Math.round(Math.min(5,Number(stores.fish)*0.08))))};\n" +
      '  const availGoods=RIVER_PARCEL_GOODS.filter(g=>(Number(stores[g])||0)>=2);\n' +
      "  if(!availGoods.length)return {good:'fish',qty:Math.min(2,Math.max(1,Math.floor(Number(stores.fish)||1)))};\n" +
      '  const good=availGoods[riverBoatHash(worldSeed,idSalt,17)%availGoods.length];\n' +
      '  const qty=Math.min(5,Math.max(2,Math.min(Math.floor(Number(stores[good])||2),2+(riverBoatHash(worldSeed,idSalt,23)%4))));\n' +
      '  return {good,qty};\n' +
      '}\n' +
      'function stepRiverBoatArrival(b,now=day(),hubSi=0){ // transfer available parcel stock without minting goods and reverse the shuttle leg\n' +
      '  if(!b||now<(b.arriveDay??-Infinity))return false;\n' +
      '  const S=W.settlements||[],srcIdx=b.si>=0?b.si:hubSi,dstIdx=b.destSi>=0?b.destSi:hubSi,srcS=S[srcIdx],dstS=S[dstIdx];\n' +
      '  if(srcS?.stores&&dstS?.stores&&srcIdx!==dstIdx&&b.good&&b.qty>0){\n' +
      '    const availStock=Math.max(0,Number(srcS.stores[b.good])||0),moved=Math.min(availStock,Math.max(0,Number(b.qty)||0));\n' +
      '    if(moved>0){\n' +
      '      srcS.stores[b.good]=Math.max(0,availStock-moved);\n' +
      '      dstS.stores[b.good]=(Number(dstS.stores[b.good])||0)+moved;\n' +
      "      if(typeof offer==='function'&&typeof GOODBASE!=='undefined'&&dstS.storage){\n" +
      '        const resPx=((GOODBASE[b.good]||1)/(W.coinWeight||1))*0.75;\n' +
      "        try{offer(dstS,b.good,'out',moved,resPx);}catch{/* ignore if storage lacks lot */}\n" +
      '      }\n' +
      '    }\n' +
      '  }\n' +
      '  const prevSi=b.si,prevFrom=b.from;b.si=b.destSi;b.destSi=prevSi;b.from=b.to;b.to=prevFrom;b.forward=!b.forward;\n' +
      '  if(Array.isArray(b.points)&&b.points.length>=2)b.points=[...b.points].reverse();\n' +
      '  const span=Math.max(2.0,b.tripSpan||3.2);b.departDay=now;b.arriveDay=now+span;\n' +
      '  const nextHomeSi=b.si>=0?b.si:(b.destSi>=0?b.destSi:hubSi),nextParcel=riverBoatParcel(nextHomeSi,(b.id||1)+Math.floor(now),hubSi);\n' +
      '  b.good=nextParcel.good;b.qty=nextParcel.qty;\n' +
      '  return true;\n' +
      '}',
  },
  {
    id: 'settle-founding-month',
    runtimeHook: 'settleFoundingMonth',
    runtimeShim: 'ensureFoundingMonthSettled',
    why: 'A world opened or frozen at day 0 stands before its first monthly livestock tick (day % 30 === 18, which stocks every herd) and its first monthly domain tick (day % 30 === 20, which raises the standing hosts), so its herds are at zero and W.armies is empty. settleFoundingMonth() lives the founding month by the model\'s own days (simTick) until herds stand and a host is raised, or both ticks have had their day: at most twenty days, the clock never written, nothing lived twice by a world already past them.',
    find: "if(typeof freedomPrepare==='function')freedomPrepare();estateEcologyPrepare();initForeignWorld();\n}",
    replace:
      "if(typeof freedomPrepare==='function')freedomPrepare();estateEcologyPrepare();initForeignWorld();\n}\n" +
      'async function settleFoundingMonth(){ // live the founding month a day at a time until its herds are stocked (tickLivestock, day 18) and its standing hosts raised (tickDomains, day 20)\n' +
      '  if(!W||!W.clock||!Array.isArray(W.settlements)||!W.settlements.length)return;\n' +
      '  const stocked=()=>W.settlements.some(s=>Boolean(s?.hm)),raised=()=>Array.isArray(W.armies)&&W.armies.some(a=>a&&!a.gone&&(a.strength>0||a.men?.length>0));\n' +
      '  for(let n=0;n<20&&day()<20&&!(stocked()&&raised());n++){ // both ticks have had their day by day 20: never more than twenty days\n' +
      '    await STORAGE_OUTCOMES.wait();\n' +
      "    if(simTick()===false)throw Error('The model would not take a day');\n" +
      '    if(n%8===7&&STORAGE_OUTCOMES.journal?.flush)await STORAGE_OUTCOMES.journal.flush();\n' +
      '  }\n' +
      '  if(STORAGE_OUTCOMES.journal?.flush)await STORAGE_OUTCOMES.journal.flush();\n' +
      '  await STORAGE_OUTCOMES.wait();\n' +
      '}',
  },
  {
    id: 'settlement-herd-totals',
    runtimeHook: 'herdTotals',
    runtimeShim: 'settlementHerds',
    why: 'Reading a settlement\'s standing livestock strictly from s.stores misses beasts recorded in per-owner s._owners ledgers before herdSync runs. Provide herdTotals(s) falling back to summing s._owners animals when s.stores is empty.',
    find: '  if(!W.prehistory&&G.herdMesh)G.herdsDirty=true;} // the flocks are laid out again when someone is near enough to see them',
    replace:
      '  if(!W.prehistory&&G.herdMesh)G.herdsDirty=true;} // the flocks are laid out again when someone is near enough to see them\n' +
      'function herdTotals(s){ // standing beasts in a place: s.stores with per-owner s._owners fallback\n' +
      '  const out={sheep:0,cattle:0,horses:0,swine:0};if(!s)return out;const st=s.stores||{};\n' +
      '  for(const k of BEASTS)out[k]=Math.max(0,Number(st[k])||0);\n' +
      "  if(out.sheep+out.cattle+out.horses+out.swine<0.5&&s._owners&&typeof s._owners.values==='function'){\n" +
      '    for(const rec of s._owners.values()){const a=rec?.animals;if(!a)continue;for(const k of BEASTS)out[k]+=Math.max(0,Number(a[k])||0);}\n' +
      '  }\n' +
      '  return {sheep:Math.round(out.sheep),cattle:Math.round(out.cattle),horses:Math.round(out.horses),swine:Math.round(out.swine)};\n' +
      '}',
  },
  {
    id: 'harbour-ferry-crossings',
    runtimeHook: 'ferryCrossings',
    runtimeShim: 'buildFerryCrossings',
    why: 'Harbours facing each other across an estuary or bay, which the roads go far round or never reach, were joined by ferries working the crossing every day (the Tagus barcas between Lisboa and Cacilhas). Give the host the short water crossings between harbours (seaRoute no longer than FERRY_MAX_M, and the road route, if any, at least FERRY_ROUND times as long), from W.settlements, seaRoute and route, so its ferries keep to real legs.',
    find: '  return ai>bi?{poly:[...poly].reverse(),len:r.len}:r;\n}\nfunction skirtCastles(pts){',
    replace:
      '  return ai>bi?{poly:[...poly].reverse(),len:r.len}:r;\n}\n' +
      'function ferryCrossings(){ // short water crossings between harbours that the roads go far round or never reach: the legs the ferries work\n' +
      '  const S=W.settlements||[],out=[],FERRY_MAX_M=6000,FERRY_ROUND=2.5; // an hour or two under oar or sail; a road this many times as long sends folk by water\n' +
      "  if(typeof seaRoute!=='function'||typeof route!=='function')return out;\n" +
      '  for(let a=0;a<S.length;a++)for(let b=a+1;b<S.length;b++){\n' +
      '    const A=S[a],B=S[b];if(!A?.harbor||!B?.harbor||!A.pos||!B.pos||Math.hypot(A.pos.x-B.pos.x,A.pos.z-B.pos.z)>FERRY_MAX_M||closedToTrade(A,B.pos)||closedToTrade(B,A.pos))continue; // no water route is shorter than the line between: plot only those a ferry could work\n' +
      '    const sr=seaRoute(a,b);if(!sr||!Array.isArray(sr.poly)||sr.poly.length<2||!(sr.len>=300&&sr.len<=FERRY_MAX_M))continue;\n' +
      '    const land=route(a,b),landLen=land&&land.len>0?land.len:Infinity;if(landLen<sr.len*FERRY_ROUND)continue; // near as short by road: folk walk\n' +
      "    out.push({a,b,key:a+'~'+b,pts:sr.poly.map(p=>({x:p.x,z:p.z})),len:sr.len,landLen});\n" +
      '  }\n' +
      '  return out.sort((p,q)=>p.len-q.len||p.a-q.a||p.b-q.b);\n' +
      '}\n' +
      'function skirtCastles(pts){',
  },
  {
    id: 'climate-weather-day',
    runtimeHook: 'climateWeatherDay',
    runtimeShim: 'layClimateWeatherDay',
    why: 'A realm snowed on every wet winter day and kept its snow by the season alone, so a Lisbon winter laid a snowpack (and cost its farms) on days its own air brings rain, and a Quebec November rained. Where a realm keeps its climate (W.climate.monthsC, the months\' mean air at sea level, January first, which a real map or a host may give), the day\'s rain or snow is the air\'s and the snow lies and melts by degree-days; where it keeps none, nothing changes. No dice are thrown in either.',
    unmirrored: 'tickWeather\'s call of climateWeatherDay in place of its two snowpack lines: runtime.js does not run the program\'s tickWeather; until the program has the passage it puts each day right after simTick (W.snowpack as it stood before the day, then climateWeatherDay), so the day\'s other ticks see the day\'s weather as the program chose it.',
    find:
      'function tickWeather(){\n' +
      '  const w=W.weather,si=seasonIdx();\n' +
      '  w.t--;\n' +
      '  if(w.t<=0){\n' +
      "    const r=rand('sim');\n" +
      '    const rainy=si===0?0.32:si===1?0.18:si===2?0.3:0.24;\n' +
      "    if(r<rainy*(W.drought?0.35:1))w.state=si===3?'snow':(chance('sim',0.25)?'storm':'rain');\n" +
      "    else if(r<rainy+0.24)w.state='overcast';\n" +
      "    else w.state='clear';\n" +
      "    w.t=2+randi('sim',5);\n" +
      "    w.wind+=(rand('sim')-0.5)*1.2;\n" +
      '  }\n' +
      "  if(si===3&&(w.state==='snow'||w.state==='storm'))W.snowpack=Math.min(100,W.snowpack+3);\n" +
      '  if(si!==3)W.snowpack=Math.max(0,W.snowpack-(si===0?2.2:1));\n',
    replace:
      "function climateDayC(){ // the day's mean air at sea level in degrees C, by the realm's climate (W.climate.monthsC: its months' means, January first), each month's mean at its middle and the year from the first of March; null where the realm keeps none\n" +
      '  const m=W.climate&&W.climate.monthsC;if(!Array.isArray(m)||m.length!==12||!m.every(Number.isFinite))return null;\n' +
      '  const f=((day()%360+360)%360)/30+1.5,i=Math.floor(f),t=f-i;\n' +
      '  return m[i%12]+(m[(i+1)%12]-m[i%12])*t;\n' +
      '}\n' +
      "function climateWeatherDay(w,si){ // the day's rain or snow and the snow lying: by the air where the realm keeps its climate (a wet day below 1.5 degrees snows and lays 3, each degree of a day's mean above freezing melts 1.2), else by the season (a winter's snowy and stormy days lay 3, the other seasons melt it)\n" +
      '  const c=climateDayC();\n' +
      '  if(c===null){\n' +
      "    if(si===3&&(w.state==='snow'||w.state==='storm'))W.snowpack=Math.min(100,W.snowpack+3);\n" +
      '    if(si!==3)W.snowpack=Math.max(0,W.snowpack-(si===0?2.2:1));\n' +
      '    return;\n' +
      '  }\n' +
      "  if(w.state==='snow'||w.state==='rain')w.state=c<1.5?'snow':'rain';\n" +
      "  if(c<1.5&&(w.state==='snow'||w.state==='storm'))W.snowpack=Math.min(100,W.snowpack+3);\n" +
      '  if(c>0)W.snowpack=Math.max(0,W.snowpack-1.2*c);\n' +
      '}\n' +
      'function tickWeather(){\n' +
      '  const w=W.weather,si=seasonIdx();\n' +
      '  w.t--;\n' +
      '  if(w.t<=0){\n' +
      "    const r=rand('sim');\n" +
      '    const rainy=si===0?0.32:si===1?0.18:si===2?0.3:0.24;\n' +
      "    if(r<rainy*(W.drought?0.35:1))w.state=si===3?'snow':(chance('sim',0.25)?'storm':'rain');\n" +
      "    else if(r<rainy+0.24)w.state='overcast';\n" +
      "    else w.state='clear';\n" +
      "    w.t=2+randi('sim',5);\n" +
      "    w.wind+=(rand('sim')-0.5)*1.2;\n" +
      '  }\n' +
      '  climateWeatherDay(w,si);\n',
  },
  {
    id: 'historical-street-hierarchy',
    runtimeHook: 'applyHistoricalStreetWidths',
    runtimeShim: 'applyHistoricalStreetWidths',
    why: 'Sixteenth-century European cities did not run 7-18 m wide boulevards everywhere: main thoroughfares were 4.5-6 m wide, residential streets 2.6-3.8 m, and medieval closes/alleys 1.5-2.3 m with houses standing flush on the street edge rather than 0.8 m back. Normalising street half-widths by kind and tightening street frontage pad lets cities pack true historical housing density.',
    unmirrored: 'streetFootprintOverlap default pad tightened from 0.8 to 0.38 m for newly laid urban lots; runtime.js mirrors streetHalfWidthOf byte-for-byte and applies it live when exporting/normalising settlement streets.',
    find: 'function streetFootprintOverlap(f,g,pad=0.8){ // segment against the road-width-expanded, rotated building footprint',
    replace:
      'function streetHalfWidthOf(kind,hw,isCap){ // 1550-era urban street hierarchy: narrower thoroughfares, tight residential lanes and medieval alleys/closes\n' +
      '  const h=Number.isFinite(hw)&&hw>0?hw:1.8;\n' +
      "  if(kind==='mstreet')return Math.min(h,isCap?5.0:4.0);\n" +
      "  if(kind==='road')return Math.min(h,isCap?2.85:2.65);\n" +
      "  if(kind==='grid'||kind==='street')return Math.min(h,isCap?2.35:2.15);\n" +
      "  if(kind==='wallst')return Math.min(h,2.25);\n" +
      "  if(kind==='quay')return Math.min(h,2.95);\n" +
      "  if(kind==='alley')return Math.max(0.75,Math.min(h*0.70,1.05));\n" +
      "  if(kind==='lane')return h>=2.0?Math.max(1.30,Math.min(h*0.62,1.85)):Math.max(0.85,Math.min(h*0.74,1.15));\n" +
      '  return Math.max(0.75,Math.min(h,2.6));\n' +
      '}\n' +
      'function streetFootprintOverlap(f,g,pad=0.38){ // segment against the road-width-expanded, rotated building footprint',
  },
  {
    id: 'historical-lane-density',
    runtimeHook: 'applyHistoricalStreetWidths',
    runtimeShim: 'applyHistoricalStreetWidths',
    why: 'Tighten founding street half-widths (HW/RHW), side-lane widths, and alley spacing so newly founded settlements form dense 1550 street grids and narrow closes instead of wide modern road corridors.',
    unmirrored: 'Founding-time layoutSettlement constants (HW/RHW, addStreet normalisation, close spacing crowd(26,16)/crowd(11,8), close half-width 0.95 m, burgher setback 0.4 m); runtime.js runs applyHistoricalStreetWidths on already-frozen saves.',
    find: ':isCap?3.4:isTown?3:2.4,RHW=saved?saved.RHW:isVil?3.2:4;',
    replace: ':isCap?2.45:isTown?2.15:1.8,RHW=saved?saved.RHW:isVil?2.4:2.85;',
  },
  {
    id: 'historical-alley-spacing',
    runtimeHook: 'applyHistoricalStreetWidths',
    runtimeShim: 'applyHistoricalStreetWidths',
    why: 'Narrow organic urban side lanes (0.66 * HW instead of 0.78 * HW) so residential cross-lanes stay authentically narrow and allow higher 1550 housing density.',
    unmirrored: 'Founding-time organic lane width factor inside layoutSettlement; runtime.js runs applyHistoricalStreetWidths on already-frozen saves.',
    find: '      const side=rr()<0.5?1:-1,hd=Math.atan2(o.tz,o.tx)+side*Math.PI/2+(rr()-0.5)*0.5,len=40+rr()*120,hw=HW*0.78;',
    replace: '      const side=rr()<0.5?1:-1,hd=Math.atan2(o.tz,o.tx)+side*Math.PI/2+(rr()-0.5)*0.5,len=36+rr()*110,hw=HW*0.66;',
  },
]);

// Complete upstream copy-back set (applied + staged) for upstreaming into Castle and Commons.
export const BOARD_UPSTREAM_ALL = Object.freeze([...BOARD_UPSTREAM, ...BOARD_UPSTREAM_PENDING]);

// Apply staged upstream passages in order, failing loudly if any anchor drifts.
export function applyPendingUpstream(source) {
  let patched = source;
  for (const { id, find, replace, count = 1 } of BOARD_UPSTREAM_PENDING) {
    const found = patched.split(find).length - 1;
    if (found !== count) throw new Error(`Staged upstream passage "${id}" drifted: found ${found} of ${count} of "${find.slice(0, 70)}"`);
    patched = patched.split(find).join(replace);
  }
  return patched;
}

// The copies assets/board/runtime.js keeps of the staged passages: {id: text} for every `//<<pending:<id>` ...
// `//>>pending:<id>` in it, the lines between the two marks as they stand.
export function pendingRuntimeMirrors(runtime) {
  const copies = {}, mark = /^[ \t]*\/\/<<pending:([\w-]+)[ \t]*\n([\s\S]*?)\n[ \t]*\/\/>>pending:\1[ \t]*$/gm;
  for (const [, id, text] of runtime.matchAll(mark)) {
    if (id in copies) throw new Error(`assets/board/runtime.js keeps two copies of staged passage "${id}"`);
    copies[id] = text;
  }
  if (Object.keys(copies).length !== runtime.split('//<<pending:').length - 1 || Object.keys(copies).length !== runtime.split('//>>pending:').length - 1) {
    throw new Error('assets/board/runtime.js has a //<<pending: or //>>pending: mark without its pair');
  }
  return copies;
}

// One text of every staged passage: the copy runtime.js runs is the passage, to the character. What a passage adds to
// the program is its `replace` less its `find`; that must be its copy and nothing more, unless the passage says in
// `unmirrored` what of it runtime.js does not keep. Throws on the first difference, naming it; answers what it checked.
export function verifyPendingRuntimeMirror(runtime) {
  const copies = pendingRuntimeMirrors(runtime), bare = (text) => text.replace(/\s+/g, ''), checked = [];
  for (const id of Object.keys(copies)) {
    if (!BOARD_UPSTREAM_PENDING.some((entry) => entry.id === id)) throw new Error(`assets/board/runtime.js keeps a copy of "${id}", which is no staged passage (promoted or removed: take the copy out)`);
  }
  for (const entry of BOARD_UPSTREAM_PENDING) {
    const copy = copies[entry.id];
    if (copy === undefined) {
      if (!entry.unmirrored) throw new Error(`Staged passage "${entry.id}" has no copy in assets/board/runtime.js and does not say why (unmirrored)`);
      checked.push({ id: entry.id, copied: 0, unmirrored: entry.unmirrored });
      continue;
    }
    if (!copy.trim()) throw new Error(`The copy of staged passage "${entry.id}" in assets/board/runtime.js is empty`);
    const at = entry.replace.indexOf(copy);
    if (at < 0) {
      // Say where the two part, so the one that moved is found without a diff tool.
      const lines = copy.split('\n'), first = lines.findIndex((line) => !entry.replace.includes(line));
      throw new Error(`Staged passage "${entry.id}" and its copy in assets/board/runtime.js have drifted apart` +
        (first >= 0 ? `: line ${first + 1} of the copy is not in the passage: ${lines[first].trim().slice(0, 120)}` : ': every line of the copy is in the passage, but not together and in that order (one dropped, moved or respaced)'));
    }
    const rest = entry.replace.slice(0, at) + entry.replace.slice(at + copy.length);
    if (bare(rest) !== bare(entry.find) && !entry.unmirrored) {
      throw new Error(`Staged passage "${entry.id}" changes more of the program than assets/board/runtime.js keeps a copy of, and does not say why (unmirrored)`);
    }
    checked.push({ id: entry.id, copied: copy.length, ...(entry.unmirrored ? { unmirrored: entry.unmirrored } : {}) });
  }
  return checked;
}

// Reverse staged upstream passages in reverse order for exact round-trip verification.
export function undoPendingUpstream(patched) {
  let source = patched;
  for (const { id, find, replace, count = 1 } of [...BOARD_UPSTREAM_PENDING].reverse()) {
    const found = source.split(replace).length - 1;
    if (found !== count) throw new Error(`Staged upstream passage "${id}" cannot be undone: found ${found} of ${count} of "${replace.slice(0, 70)}"`);
    source = source.split(replace).join(find);
  }
  return source;
}

// node scripts/board-upstream.mjs --check: reads the two files, writes nothing.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--check')) throw new Error('node scripts/board-upstream.mjs --check');
  const checked = verifyPendingRuntimeMirror(readFileSync(new URL('../assets/board/runtime.js', import.meta.url), 'utf8'));
  console.log(`OK ${BOARD_UPSTREAM.length} passages applied; ${checked.length} staged and NOT in assets/board/game.js, run from their copies in assets/board/runtime.js:`);
  for (const { id, copied, unmirrored } of checked) console.log(`  ${id}: ${copied ? `${copied} characters, the same` : 'no copy'}${unmirrored ? `; not kept there: ${unmirrored}` : ''}`);
}
