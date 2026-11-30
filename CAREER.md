# Career design

The game to build first: a life at sea from 1492 to 1689, covering New World discovery, colonization or resistance to it, and piracy. The simulation stays open to ancient or modern eras later, but those eras are a constraint on the structure, not current scope.

The life begins ashore. In spring 1550 the player is a child of Lisbon, one of the town model's own children, watching the fleets from a wall above the Tagus. They run errands for hire, learn a sea trade, sign on as a ship's boy, cross to Brazil or the Indies, and only later command. 1550 is where the boards are baked and the voyage already starts (`DEFAULT_DEPARTURE` in `js/voyage/passage.js`). An adult life from there spans the Tamoio war, the corsairs of the 1550s and 1560s, Alcácer-Quibir, the fall of Portugal to Philip II and the Armada. Those are the turning points the player can bend.

## What keeps a player playing

Four drives. Every system must feed at least one of them, or it waits.

- **Exploration.** The chart holds only what the player has seen, been told or bought. Coasts, rivers, peoples and harbours are found and named. Knowledge is property: it can be presented to a crown, sold to its rival, or kept.
- **Challenge.** The sea is hard and honest: weather, reckoning, shoals, gunnery, boarding, scurvy and wounds. Ashore the challenges are debt, rivals, patrons, the law and the Inquisition. Skill, not grind, decides the outcome.
- **Rising.** The player's reach widens chapter by chapter: what they can see, then what they can make, the work they do aboard, what they steer, what they command, what they own, and finally what they govern. Status is how that reach shows in the world: rank aboard, estate ashore, a house, an office, a captaincy.
- **Leaving a mark.** Ports grow, or fail, by the player's money and choices, because the town model builds what is funded. Nations survive or fall, and crowns gain or lose coasts. The ending shows the world the player left behind.

## Goals

- **The player is a person of the town model.** They are born into a real household, with parents, kin, inherited traits and the model's skills ([folk card](js/folk-card.js)). The model ages them, marries them and buries them under the same rules as everyone else. The start is a circumstance, not a class: an orphan of the Ribeira, a fisherman's child in Alfama, a roper's son, a merchant's younger son or a squire's page.
- **Roles emerge from actions.** There is no class to pick. A player becomes a trader, pirate, loyal subject, traitor, friend to Indigenous nations or compassionate helper by what they do.
- **Six measures of a life:** wealth, marriage and family, reputation with each power and nation, health, influence, and greater good. Greater good cannot be bought. The ending also shows what became of the world.
- **Losing does not end the game.** Sinking or capture costs the ship, cargo and health, and may mean ransom or being marooned. Death ends a life, not the game. An heir of the model carries on: a child, sibling or other kin inherits the house, what is left of the purse, and the record of service. The game ends only when the line has no heir.
- **History is a baseline.** A passive player sees history as it happened. Player actions shift who holds each port, which empire prospers and which nations survive.
- **The player cannot be a slaver.** See [The slave trade](#the-slave-trade).

## A life in chapters

The ages and ranks below are a typical life, not a script. Each chapter teaches, in play, a system the next one depends on, so the opening doubles as the tutorial.

| Chapter | Age, year | The player can | What it teaches |
|---|---|---|---|
| The wall | 8, 1550 | Watch, walk and ask | The city, its people, the fleets |
| Errands | 8–11 | Run errands for hire, take a boat's tiller on the Tagus | Streets, persons, money, small-boat sailing |
| Apprenticeship | 11–14 | Work a sea trade under a master | One shipboard competence |
| Grumete | 12–18 | Work the ship: pumps, sheets, lookout, the helm under the pilot's eye | Ship handling from below; the voyage itself |
| Sailor, then petty officer | 18–25 | Stand watches, lead a gang, carry a liberty chest | Trade, crew, the ship's systems |
| Master or pilot | 25+ | Run the ship or navigate it | Command without ownership |
| Captain | — | Command a ship: by purchase, prize, election or royal commission | The full game at sea |
| Patron | — | Hold a house, an office, a captaincy; fund works | Shaping ports and history |

**The opening.** The opening has to land in its first ten minutes.

1. **Choose the child.** At dawn on the Ribeira, women ladle rice, couscous and chickpeas to the boys who work for hire. The camera moves among the model's children at play. The player picks one, reads their folk card (household, parents, trade, character) and becomes them.
2. **The wall.** From a wall at Belém the child watches the spring fleet weigh: the royal salute, families on the strand, an old man scorning the vanity of voyages (Camões's *Velho do Restelo*, 1572). A sailor, a real person of the model, tosses the child a coin and an errand. The dream is set as an objective: a berth on a ship.
3. **Errands.** The player runs the waterfront in first person at a child's eye height, carrying messages and parcels for coins. Each errand introduces a person who matters later: a master, a pilot, a merchant, a gunner, the orphans' college. Within the first quarter hour a boatman lets the child take the tiller on the Tagus. That is the sailing tutorial, and the first time the physics are in the player's hands.
4. **Years pass.** Seasons go by in short vignettes. Who the child impressed decides which masters will take them.
5. **The signing.** The child is entered on the ship's roll, the parents draw the advance pay, and the farewell is at Restelo. From the deck the child looks back at the wall where they sat.

The first mate is a childhood friend: another child of the same streets, who signs on beside the player ([first mate](js/first-mate.js)). The mate is still a villager of the start port, as the storyteller design requires, and their bond begins in play rather than in a menu.

From the wall to the first command takes 6–10 hours of play. Players who want the sea at once can begin at the mast (aged 18, a sailor) or in command (aged 30, master of a caravel). Either way their past is filled in from a plausible life in the model.

**Girls.** A girl signs on disguised as a boy, as Catalina de Erauso did at Sanlúcar in 1603. Once she has proved herself aboard, nobody cares, and she rises by the same ranks and roads as anyone else. This bends history on purpose: girls were not crew, and women were often barred from ships. Her roads ashore stay open as well. The king's orphan girls were sent to Brazil and India to marry, and widows kept their husbands' shops and shares.

**Apprenticeships and what they leave.** Each trade is a short, skill-based task built on a system the game already has. It leaves a lasting competence aboard and a master who remembers the player.

| Trade (Lisbon workplace) | Built on | Afloat it gives |
|---|---|---|
| Boatman or fisher (the Ribeira, Alfama) | Sailing, rowing | Small-boat and inshore handling, pilotage of a river |
| Carpenter or caulker (Ribeira das Naus) | `js/hull-holes.js`, `js/hull-flood.js` | Faster plugging and repair; a true appraisal of a hull before buying |
| Roper (the ropewalk) | Rigging | Rig repair aloft |
| Cooper | Provisions | Casks that keep water and food longer |
| Gunner (the crown's gunners) | `js/gunnery-*.js` | Faster and truer gun crews; a gunner's berth |
| Compass and chart (the royal storehouse) | `ASTRO_NAVIGATION.md`, `js/voyage/` | Better reckoning; the road to a pilot's examination |
| Clerk (a merchant's counting house) | `js/career-trade.js` | Prices, credit, consignments; the road to factor and owner |

Cooper, roper, carpenter, smith, chandler, merchant, boatman and fisher are already trades of the model. Caulker, gunner, compass-maker and sailmaker are crown or yard offices that sit on our side of the model, at the Ribeira das Naus and the royal storehouse. That suits the history, where both were the king's yards.

## Ashore and afloat

Nothing won at sea pays off at sea; it pays off ashore. Nothing sought ashore is won ashore; it is won at sea. Every land system must change what a voyage is for or how it goes. Every sea outcome must change something a person ashore can see.

| Ashore the player… | …which at sea means |
|---|---|
| Learns a trade, studies for an examination | Competence aboard (see above) |
| Takes a berth, a consignment in the liberty chest, a share in a hull, a crown commission or a letter of marque | What the voyage is for, and who has a claim on its outcome |
| Recruits crew from the town model | Crew with names, kin and skills. Those killed leave widows and orphans the player meets ashore |
| Gathers rumours, charts, pilots and interpreters | Where to go and what waits there |
| Petitions the crown, marries, buys a house, holds an office | Standing that buys bigger ventures, protection and pardons |
| Funds a wharf, a fort, a school or a hospital in a port | A port that builds, shelters, supplies and fights for the player's ships |

The return runs the other way: cargo becomes money, a prize becomes money and notoriety, service becomes a record to petition with, a chart becomes knowledge to sell or present, and the dead become obligations.

Talk is the main act ashore. People speak from their model records through the built-in contextual buttons ([mate counsel](js/mate-counsel.js)). With the storyteller paired, each person is played by an agent given only that person's brief. Either way, no ashore system may depend on the storyteller.

## Ranks, pay and command

Grounded in Portuguese and Spanish practice (see [sources](#sources-for-the-life)):

- **Ranks.** Page (pajem), ship's boy (grumete), sailor (marinheiro), boatswain's mate (guardião), boatswain (contramestre), master (mestre), pilot and under-pilot, captain. Carpenter, caulker, cooper, barber-surgeon, steward (despenseiro), master gunner and gunners hold berths of their own. Portuguese grumetes were often children of 9–16; Spanish ones were 15–20. A grumete became a sailor at about 20.
- **Pay.** A grumete earns half a sailor's pay and a page a quarter. Parents draw a child's pay, so in the model it goes to the household. Prize shares are two parts for a sailor and one for a grumete.
- **The liberty chest.** Each rank carries a duty-free allowance of private cargo: for a sailor in 1500, one chest and ten quintals of pepper. That is how the trader loop starts, years before the player owns a ship. Officers could sell their allowance to merchants, and the crown abolished it in 1602.
- **Literacy is the gate.** About a fifth of Spanish sailors could sign their names. Letters and reckoning are already skills of the model, and a master or pilot needs both.
- **The pilot's examination.** The pilot is examined aloud before the cosmographer and senior pilots, bringing his own chart and instruments. The game's reckoning and astro-navigation become that examination. Seville barred foreigners, which is a real wall for a Portuguese player.
- **Five roads to command.** Portuguese royal captains were nobles named by the king, so a commoner takes another road:
  1. *Master-owner.* Save from the liberty chest, buy shares in a caravel and sail her as master. (Shared ownership of hulls is from memory; to source.)
  2. *Crown service.* Serve in the armadas, petition with a record of service, rise to squire or knight, and receive a royal command.
  3. *Prize or election.* Take a ship, or be chosen by a crew that took one.
  4. *Another crown.* A captured pilot serves the enemy, as Nuno da Silva did for Drake and Simão Fernandes for Walsingham. That is the traitor's road.
  5. *Interpreter.* Stay ashore among a nation, as two of Cabral's grumetes did at Porto Seguro in 1500. Learn the language and broker between peoples. Command here means canoes and alliances.

## Standing

Status is a visible ladder, and each rung opens doors at sea.

- **The record of service.** The game keeps the player's deeds the way the crown's register of grants did (kept from 1547). Petitioning with it can bring a pension, an office, the habit of the Order of Christ, or rank: squire, knight, and then fidalgo. A craft past counts against a knight, so a gunner-born captain must earn more. Records could pass to kin, and the game's do too, which lets an heir begin with a parent's services.
- **A house.** Once ennobled, the player's household becomes a house in the model's sense. Only then do the model's ruler's commands, now held only by the player's house, become the player's tools: schools, guild charters, a commune charter, works.
- **Offices and captaincies.** Town offices come first (alderman, judge, mayor). Above them stand a royal captaincy at sea, a fortress, a colony's governorship, or a Brazilian captaincy as grantee (donatário), with jurisdiction, rents and the duty to settle the land at the grantee's own cost. Of the 1534–36 captaincies only Pernambuco and São Vicente prospered, through sugar and Indigenous alliances. That is the hard end-game of shaping a port.
- **Other ladders.** Notoriety for a corsair; kinship and a voice in council among a nation; credit and a fleet for a merchant prince. Each power has its own rungs.

## Exploration

- The chart starts with what the player was taught and grows by sight, report and purchase. Rumours carry an accuracy, and some are false.
- Discoveries are presented to a crown for reward, sold to a rival (treason), or kept for private advantage.
- Unknown coasts, rivers (the Hudson and Columbia modules), reefs and nations are the frontier. First contact carries consequences: epidemics travel with the crew ([Indigenous nations](#indigenous-nations)).

## Turning points, 1550–1600

History runs as it happened unless the player bends it. Each turning point is era data: its forces, a baseline outcome and the levers a player can pull. None is a cutscene.

| Year | Turning point | The player's levers |
|---|---|---|
| 1554–67 | The Tamoio Confederation and the French at Rio | Arms, warning, food, interpreters, or treason to the Portuguese crown |
| 1555 | French corsairs in the Indies (from memory: Havana burned; to verify) | Defend, warn or join |
| 1564–65 | The French in Florida (from memory; to verify) | Supply, rescue or betray |
| 1578 | Alcácer-Quibir: about 8,000 dead and 15,000 captured | Ransom captives through the Misericórdia; patrons die and debts fall due |
| 1580 | The succession: the Prior of Crato against Philip II; Alcântara | Choose a king. Loyal subject and traitor change meaning |
| 1582–83 | The Azores hold for the Prior (from memory; to verify) | A naval war the player can win |
| 1588 | The Armada fits out in Lisbon | Sail with it, supply it or warn its enemies |

## Ports

Every port offers a market, a shipyard, tavern rumours (sometimes false), assignments from governors, and society for patrons and courtship. Indigenous towns offer trade, healers, council and stories.

## Indigenous nations

Each nation tracks population, food, defence, unity, knowledge and trust. Sovereignty depends on the weakest, so no single tool is enough: medicine alone leaves survivors to be conquered, guns alone leave armies to die of plague, and treaties alone get broken.

| Tool | Counters | Catch |
|---|---|---|
| Medicine and knowledge | Epidemics | No germ theory or vaccine yet, so the tools are quarantine, nursing, food, and variolation learned on distant voyages. A crew can carry plague ashore |
| Guns and training | Conquest, slave raids | Powder creates dependency and arming one nation can start an arms race. Gunsmiths and training outlast shipments, and the Crown calls it treason |
| Language and law | Treaty fraud, legal dispossession | Law protects only with force behind it, and interpreters can be turned |
| Brokering alliances | Divide and conquer | European allies come with strings attached |

Also needed: food and land, fighting slavers, and time, because the aim is to delay colonization until populations recover. Knowledge flows both ways: nations can teach cures, piloting and local medicine. They have their own agendas and can refuse, bargain or turn on the player. The best ending is one where they no longer need the player.

Historical details in this design were written from memory and must be checked against sources before becoming in-game text.

## The slave trade

It exists in the world as an atrocity to fight. No market, cargo, assignment, prize choice or ending lets the player buy, sell or hold people, and no later system may add one. Capturing a slaver frees her captives. Indigenous crews cannot be pressed into service: their prize choice frees them instead.

About a tenth of Lisbon in 1551 was enslaved: water-carriers, porters, the crown's own Slave House. The opening must not hide that, nor make it scenery. Enslaved and freed Africans are persons with names, as every figure ashore is, and the city's hierarchy shows in places like the King's Fountain, where the spouts were assigned by status. The abuse of children aboard ship is recorded, and it is never depicted.

## Arms

| Who | Ranged | Hand to hand |
|---|---|---|
| Taíno canoe | Bows, fire arrows | Macana |
| Oseberg, Lusoria | Bows, fire arrows | Sword |
| Gipsy Moth IV | None | Cutlass |
| Niña, Pinta, Santa María, Flying Cloud, Victory | Their authored guns | Cutlass |

- Canoes and yachts carry no guns by default. A shipyard may later fit swivels to a hull as a deliberate purchase.
- Shots hurt the bodies they reach. Above the rail is open air; below it the hull shields the crew, though a shot striking a bulwark or breaking through throws splinters at those close by. A small count stands in for hands not drawn, such as below decks.
- Arrows never breach a hull. Those that reach a body stay in it, fixed to the bone they struck. A fire arrow can catch rigging or timber: crews douse one, but several on one spot outrun them.
- A ball kills whoever it meets and flies on. It may take a limb, break it or crush a chest. Splinters can break limbs. A new ship or a pressed replacement starts whole.
- Muskets and pistols come later, as further rows in `GUNNERY_WEAPONS` and `VESSEL_SIDEARMS`.
- Archers stay abstract until crews can carry visible bows. Bows also borrow a clipped slap sound until they have recordings.
- A lost limb collapses at its joint. There is no separate severed piece and no blood yet.

## Trade

A ship moored within 700 m of a port's buildings can go ashore. Each port belongs to a trading region and sells only what its region can supply, but buys anything. Buying and selling move the price against the trader, and it recovers over months. Cargo is real weight on the hull, and a hull carries about a third of her own mass. Wages run with the calendar. Repairs take days in the yard, and a port with no yard only patches. Losing a ship loses her cargo and half the purse. Retiring ends the life with a title earned from what the player owns, and the screen shows only what the game tracks.

Prices, costs and hull values are authored for play. They have not been tuned over a long game.

## Landfall and warp

Warp stops when land comes into range, with the land in the spyglass. The player may force warp further, and warp then slows and ends on its own before she can touch anything.

- The land-ho call waits until the 3D coast is in memory and land stands above the horizon from the masthead, usually 12 to 25 km off. The spyglass opens on the highest land in view and holds on it against her roll.
- Forced warp stops short of danger by 800 m or four minutes' sailing, whichever is further. It reads the real terrain along her ground track. Where only the coarse map is known, it stops 4 km off the mapped coast.
- A warp cut short by danger strikes all sail, so she lies safe with nobody at the helm.
- Warp is refused with an enemy in range and drops if she takes the ground.

By night the stop is the same, because the rule protects the ship and does not depend on what the lookout sees. The call changes: a dark line under the Moon, or on a moonless night signs of land and the pilot's reckoning. Either way the player may lay to until first light.

The history this rests on:

- Columbus, [Diario, 11 and 12 October 1492](http://historyisaweapon.org/defcon1/diarioofchristophercolombus.html): land seen at two hours after midnight about two leagues off; all sail hauled down except the mainsail, and they "jogged on and off" until daylight. Signs that day included petrels, a green bulrush, a stick worked with iron and a plank.
- Pilots [over-reckoned distance run on purpose](https://doi.org/10.1016/0083-6656%2885%2990031-5) so as to expect land early (Enciso, 1519). Not modelled yet.
- A deep-sea sounding meant [heaving to, and could take several hours](https://doi.org/10.1080/01402399908437760). Not modelled yet.
- Santa María [grounded in the early hours of Christmas Day 1492](https://history.com/articles/christopher-columbus-ships) with a cabin boy at the tiller and most of the crew asleep.

No source was found for how far land shows on a moonless night, or for hearing surf or smelling land on these voyages. The moonless call text is authored.

## What the engine lacks

Surveyed 30 November 2026. The town model already holds both ends of the life: at one end children, households, seven-year apprenticeships, guilds, marriage and inheritance; at the other a ruler's house with commands over schools, guilds and charters. The middle, the sea career, is ours to build.

- **The player is not a person.** The captain is an authored deck hand (`js/crew.js`). Ashore the player is a camera (`js/main.js`). There is no age, household or skill for the player.
- **Embarking is narrow.** `embark()` in `assets/board/runtime.js` takes one person aged 14 or over and records them as mate. It must take pages and boys from 8, several persons, and the true berth.
- **No sea trades in the model.** Caulker, gunner, sailmaker, pilot and compass-maker must live on our side, as crown and yard offices. The vendored model is not edited.
- **No leap of years.** The model lives day by day in a worker (`js/board-life.js`). Whether Lisbon can live four years in the minutes a chapter break allows is unmeasured. That is the first spike.
- **Crew are not persons.** Hiring tops up a count, and `crewStationIdentity` recycles names. The first voyage needs shipmates from the model, and the later goal of persistent shipping needs it for every ship.
- **Two currencies.** The model pays in crowns, the career in pesos. Era data should give each power its money (réis and cruzados, maravedís and pesos) and their rates.
- **No playing a crew member.** The crew-work and aloft systems drive hands, not the player. A grumete needs tasks the player performs on deck.
- **Not started:** reputation per power, assignments, the record of service, the player's marriage and ageing (steps below).

## Build order

1. **Foundation (done):** prize choices, one owner for damage and repairs, fresh encounter ships, a real sinking outcome, one save file, current tests.
2. **Trader loop (first pass, done):** market, shipyard and money, leading to a first ending screen.
3. **The player is a person.** The player becomes a record in the model: household, age, the model's skills plus sea skills on our side. A child-height walker. `embark` widened. The leap-of-years spike, measured on Lisbon.
4. **The opening slice.** Lisbon, spring 1550: choose the child, the wall, errands, the Tagus tiller, one apprenticeship (gunner or compass, because those systems exist), the signing, a first voyage as grumete to Bahia with the player at a crew post, and landfall at Salvador. This is the hook, and the test of steps 1–3.
5. **Ranks and the chest.** Promotion, pay to the household, the liberty chest, prize shares, the record of service and the five roads to command.
6. **Wider world:** reputation per power, assignments, rumours, encounters using all nine ship models.
7. **Nations:** the model above, epidemics and the four tools.
8. **Standing and ports:** petitions and grants, the house, offices, and patronage through the model's own commands.
9. **Turning points:** the 1550–1600 table as era data.
10. **A full life:** marriage by the model's rules, heirs inheriting services, ageing and the full ending.

## Structure

- `js/vessel-damage.js` owns repairs, restores and refloats. Fresh hits stay in `js/gunnery-control.js`. Hull integrity is derived from `hullDamageJoules` and flooding is carried in `boat.cargoTonnes`, so never set either alone: use `setVesselHullIntegrity`, `repairVessel` and `pumpVesselDry`. `damage.sunk` and `damage.settledWreck` are the only wreck flags.
- `resetVesselDamageState` makes a pooled hull a new ship. Call it through `prepareEncounterVessel` in `js/main.js`, which also restores geometry and revives the company.
- `js/career-save.js` owns the one saved game (`waterworld.career.v1`): voyage, vessel, sovereignty, share URL and career record. It holds no DOM or GPU code. A tab writes only after it owns the save, through continuing, starting fresh or having nothing to protect, so a shared link cannot overwrite a voyage. The URL remains a shareable scene, not the save.
- `js/career-ui.js` holds career DOM.
- `js/career-era.js` holds one era's goods, currency, powers, hulls, costs and fortunes. `js/career-trade.js` is the pure money rules over a ledger kept in the save as `career`. `js/career-port.js` applies them to the live ship and saves after every change.
- `js/crew-wounds.js` owns body hits, stuck arrows and injuries. A hit waits as a pending wound until the next pose finds the nearest bone. `applyCrewCasualtiesAndMorale` keeps the counts, and only a magazine blast still harms by area.
- `GUNNERY_WEAPONS` in `js/gunnery-state.js` says what a battery fires: its ammunition, whether it burns powder and how far it reaches. Check it rather than testing for a model id.
- New career systems take powers, goods, currency, tools and timelines from era data rather than from the core. Do not add new `1550`, `cannon` or crown literals to career code.
- Build rules: `build.mjs` concatenates modules into one scope with an explicit `order`, so new modules must be added there and top-level names must be unique across `js/`.

## Testing

Run `npm run build` first, because Git does not track the single-file bundles several tests read. `npm test` defaults to SwiftShader in parallel, which times out on many GPU tests. Use `WEBGPU_BACKEND=metal node --test --test-concurrency=1`. `tests/career-loop-gpu.test.mjs` plays the foundation through the real game.

## Sources for the life

Gathered 30 November 2026. Wikipedia is marked where it was the only source. Check each claim before it becomes in-game text.

- Crew, ranks and duties of an India nau; pay, pepper quintals and liberty chests in 1500 (Wikipedia only): [Carreira da Índia](https://en.wikipedia.org/wiki/Carreira_da_%C3%8Dndia); [Viver no mar](https://alvarovelho.net/images/patrono/Viver_no_mar.pdf).
- Portuguese grumetes aged 9–16 from poor and orphaned families, with parents drawing their pay (Ramos, in Del Priore, *História das Crianças no Brasil*): [copy](https://passeidireto.com/arquivo/147481490/historia-das-criancas-no-brasil).
- Spanish ranks and pay, 1567–1623: [Revista de Indias](https://revistadeindias.revistas.csic.es/index.php/revistadeindias/article/download/1197/1746/2169). Ages of pages, grumetes and sailors: [Redalyc](https://redalyc.org/journal/600/60075325005). Literacy: [Iberoamericana](https://journals.iai.spk-berlin.de/index.php/iberoamericana/article/download/482/167/1175). Foreigners, one crewman in five and half of them Portuguese: [JSTOR](https://jstor.org/stable/10.2307/2651152).
- Liberty allowances withdrawn in 1602: [GJHSS](https://socialscienceresearch.org/index.php/GJHSS/article/download/3096/2-Slaves-on-the-Return-Voyage_fo).
- Pilot examinations. Seville: [Hispania](https://hispania.revistas.csic.es/index.php/hispania/article/download/326/324), [Salamanca](https://revistas.usal.es/tres/index.php/0212-0267/en/article/download/hedu201736229252/18425/61703). Lisbon, the 1592 regulation after a lost one of 1559: [U. Porto](https://repositorio-aberto.up.pt/bitstream/10216/64528/2/16124.pdf). Pilots made squires and knights: [U. Lisboa](https://repositorio.ulisboa.pt/bitstreams/e898c55a-f29c-4b12-96c7-51a103d4b41b/download).
- Lisbon apprenticeship: terms of 4–9 years (ropemaking 5), starting at 11–18: [Filorbis](http://filorbis.pt/educar/histFormProf22.htm). Ribeira das Naus masters and apprentices: [Técnico](https://scholar.tecnico.ulisboa.pt/api/records/b3394556-3d03-40eb-b405-c7e9c1461f1f/file/87742856243a2e060fa0bf983cee9d215a71757e47d61eb5a589091425b2efa9.pdf). The crown's 100 gunners, 1515: [U. Lisboa](https://repositorio.ulisboa.pt/bitstream/10451/6805/1/ulfl105408_tm.pdf).
- The Ribeira at dawn, women feeding the boys who worked for hire: [Comida de rua](https://estudogeral.uc.pt/bitstream/10316/44907/1/Comida_de_rua_na_Lisboa_Moderna_secs._XV.pdf). The orphans' college (1549), its "lost boys" of the Ribeira, and seven sent to Bahia in January 1550: [SciELO](https://scielo.br/j/heduc/a/7RVfgNKZzQLC36DK7N5yPwH?lang=pt).
- Lisbon about a tenth enslaved in 1551: [UNL](https://run.unl.pt/bitstream/10362/162831/1/O_Algarve_na_Primeira_Globaliza_o_Colet_nea_de_Estudos.pdf). The King's Fountain and its spout rule: [Gilder Lehrman](https://gilderlehrman.org/ap-african-american-studies/unit-1/southern-central-and-east-africa/kings-fountain-1570-1580), [Buala](http://buala.org/pt/a-ler/ser-escravo-quadros-de-um-quotidiano-dos-trabalhos-e-dos-dias).
- Cabral's two grumetes who stayed at Porto Seguro: [Caminha's letter](https://antt.dglab.gov.pt/wp-content/uploads/sites/17/2010/11/Carta-de-Pero-Vaz-de-Caminha-transcricao.pdf). Nuno da Silva taken by Drake: [Library of Congress](https://loc.gov/collections/sir-francis-drake/articles-and-essays/drake-biography/the-famous-voyage). Simão Fernandes: [NCpedia](https://ncpedia.org/biography/fern%C3%A1ndes-fernando-simon).
- The register of grants from 1547: [Academia](https://academia.edu/36059389/O_ALGARVE_E_AS_PRA%C3%87AS_MARROQUINAS_NOS_LIVROS_DE_PORTARIAS_E_DE_MATR%C3%8DCULA_DE_MORADORES_DA_CASA_REAL_S%C3%89CULOS_XVI_a_XVIII). Service records passed to kin and traded: [Análise Social](https://revistas.rcaap.pt/analisesocial/article/download/35367/24540/156636).
- Brazil's captaincies: [UFC](https://repositorio.ufc.br/bitstream/riufc/53385/1/2015_art_gcmcabral_senhorios.pdf), [Biblioteca Nacional](https://bndigital.bn.gov.br/dossies/projetoresgate/acervo-digital/capitanias/pernambuco), [MultiRio](https://multirio.rio.rj.gov.br/index.php/historia-do-brasil/america-portuguesa/80-ocupa%C3%A7%C3%A3o-litor%C3%A2nea/8727-o-sistema-de-capitanias-heredit%C3%A1rias).
- The Tamoio Confederation: [Rio Memórias](https://riomemorias.com.br/memoria/os-tamoios). Enriquillo's peace, 1533: [Cambridge](https://cambridge.org/core/product/identifier/s0003161500059277/type/journal_article). Portuguese cod off Newfoundland from 1501: [MARE](https://marecentre.nl/mast/documents/CodGodCountryandFamily.pdf).
- Women: the king's orphan girls: [SciELO](https://scielo.br/j/tem/a/XCNdDCpLmLC7N9ffscmZyhm?lang=pt). Women's trades in Lisbon: [Free Library](https://thefreelibrary.com/Work+and+identity+in+early+modern+Portugal%3A+what+did+gender+have+to+do...-a088583557). Catalina de Erauso: [UMD](https://eada.lib.umd.edu/text-entries/the-autobiography-of-dona-catalina-de-erauso).
- The Armada in Lisbon, 1588: [BHS Portugal](https://bhsportugal.org/uploads/fotos_artigos/files/Spanish_Armada_in_Lisbon.pdf). Alcácer-Quibir (Wikipedia only): [Battle of Alcácer Quibir](https://en.wikipedia.org/wiki/Battle_of_Alc%C3%A1cer_Quibir).

Sources disagree on several points: the ages of grumetes (Portuguese children against Spanish youths), the size of the Ribeira das Naus workforce, and the date of the Prior of Crato's acclamation. Unsourced: years served at each Portuguese rank, apprentices' board and lodging, and any documented Portuguese grumete who rose to pilot.
