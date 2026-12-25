# Waterworld Musculoskeletal Motor Training Regime

Authoritative engineering guide for training, verifying, transferring, and deploying pure **299-muscle (`C_MODE = 0`)** motor policies on the Waterworld musculoskeletal human body.

> **Core Principle**: Every skill executes as raw neural excitations to 299 anatomical muscle groups (807 bone-wrapped muscle/ligament lines) on an MRI-derived 202-bone skeleton under Earth gravity (`9.81 m/s²`), real segmental inertia, and volumetric flesh self-collision — **zero artificial pose pins, zero runtime PD springs, zero global stiffness knobs, and zero non-physical dampers**.

> **Law 0 — Universal Human Body Physiology & Environment Layer (Zero Per-Task Silos)**: Every biomechanical or environmental discovery validated on one skill is a property of the **human body**, not that single task, and **must** live once in the shared core of `js/wgsl/human-gym.js` across **all** tasks:
> 1. **Universal Physiological Energy & Minimum-Jerk Core**: Volume-weighted ATP cost (`metab`), fiber fatigue (`fatigue`), mechanical joint work (`|tau * qd|`), and activation smoothness (`rate`) are computed **once** in the shared preamble of `score()` and applied to **every** task (`stand`, `walk`, `run`, `sprint`, `crawl`, `drag`, `rise`, `standup`, `onefoot`, `brace`, `carry`, `haul`, `tiller`, `emote`, `sword`), scaled only by athletic intensity — never `0`.
> 2. **Universal Vestibulo-Collic Gaze & Head Stabilization**: Horizon-level inter-pupillary roll (`headRollLevel`), angular-whip damping (`headSteady`), and intent gaze (`headLookGoal`) apply across **all** upright, locomotion, crawl, rising, and action tasks.
> 3. **Universal Long-Stride Gait Physics**: Both bipedal locomotion (`T_WALK`) and quadrupedal crawling (`T_CRAWL`) forbid micro-jitter step farming and reward completed alternating swings (`airScale^3 * passLen^2` touchdown + achieved-stride-length `strideGate` + slow `2.5 s` alternation window) so calm, long, pendulum-efficient strides emerge naturally.
> 4. **Universal 35% Calm-Flat / 65% Real-Environment Split**: Every ground locomotion and balance task (`stand`, `walk`, `run`, `sprint`, `carry`, `crawl`) reserves **35% pure calm flat episodes** even at `L1.00` (preventing anxious pre-bracing or leg pumping) while the remaining **65%** introduces gentle terrain hills (`E_SLOPEX/E_SLOPEZ`), rolling decks, and physical impulses.
> 5. **Zero Legacy Compensations**: No static joint-pose pulls during motion, no stride-choking envelope clamps, and whenever an upstream physics/reward bug is fixed, retrain fresh (or wipe affected output rows) so old biased weights never persist.

---

## 1. Anatomical & Physical Verification Gates (Pre-Training Prerequisites)

Before training or retraining any policy after a body, bone, route, or collision change, all five gates below **must** pass:

| Gate | Command | Pass Criterion |
|---|---|---|
| **1. Body + Volumetric Flesh Rebuild** | `python3 scripts/build-human-body.py` | Rebuilds `assets/crew/human-body/body-male.json` and automatically runs `scripts/build-human-volumes.py` so the **18 volumetric flesh/muscle self-collision capsules and 59 self-collision pairs** (`0.00 cm` T-pose overlap, negative neutral-hang clearance) are never dropped. |
| **2. Bone-Wrapped Muscle Routing** | `node scripts/build-human-routes.mjs --missing && node scripts/build-human-muscle-reach.mjs` | Routes muscles over real 3D bone occupancy (`bone-occupancy-male.bin`) with anatomical retinaculum/hood tethers (`tie`: e.g. `6 mm` bicipital groove, `8 mm` deltoid hood) so lines never slip off joints. |
| **3. Published Moment-Arm Benchmark** | `node scripts/check-human-leverage-published.mjs` | Matches published cadaveric moment-arm studies (Delp, Ackland 2008, Kuechle 1997, Murray, Arnold) — currently **23/24 pass** (shoulder, elbow, hip, knee, ankle). |
| **4. Muscle Teacher & Clamps Audit** | `node scripts/check-human-teacher.mjs` | **0 clamps** across all 6 anatomical test suites. |
| **5. GPU ↔ CPU Physics Parity** | `node scripts/check-human-body-gpu.mjs` | Max position divergence `<= 2.0e-5 m` across all 6 suites between `js/human-body-sim.js` and `js/wgsl/human-body-physics.js`. |

When bone geometry changes (e.g. scapula/clavicle alignment in `scripts/bodyparts3d_frame.py`), re-export the 202-bone MRI diagnostic mesh (`skeleton-phys-206.bin`) so 3D anatomy renders stay 1:1 with the simulated skeleton.

---

## 2. Observation Space & Biological Sensory Bus (`OBS = 383`)

Every policy shares the same **`383`-float** observation layout (`js/human-policy.js`, `js/wgsl/human-gym.js`):

- **Proprioception & State (`359` floats)**: Ground-relative pelvis height `(pos.y - groundAt) - 0.5`, pelvis up vector, local pelvis linear & angular velocity, active joint angles & velocities (`jointSeen = 0` on unsteered finger/thumb DOFs to avoid lightweight rattle), 6 contact-force channels (`footL`, `footR`, `palmL`, `palmR`, `handBack`, `other`), 5 key-body relative positions (`footL/R`, `handL/R`, `head`), goal direction, commanded speed, one-hot task ID, optional target pose / time channels.
- **Biological Sensory Bus (`24` floats, `O_SENSE`)**:
  - **Active today (`16` channels)**: world-space head orientation/horizon (vestibular otoliths), head angular velocity (semicircular canals / retinal slip), gaze-to-goal alignment, bilateral foot/palm/skin load & contact cues.
  - **Pre-wired zero-neutral (`8` channels)**: reserved for future tactile/surface texture, thermal, vibration, acoustic, and visual-salience stimuli so policies trained now are forward-compatible without retraining input dimensions.
- **Vestibulo-Collic Head Stabilization (`js/wgsl/human-gym.js`)**:
  - Rather than rigidly pinning neck angles to zero, rewards keep the inter-pupillary line level with the world horizon (`headRollLevel = exp(-18.0 * headRightW.y^2)`), damp world-space head angular whip (`headSteady = exp(-1.20 * |headW|^2)`), and steer gaze toward the travel/action goal (`headLookGoal`) so the neck naturally counter-tilts against trunk sway and rolling decks.

---

## 3. The Three-Stage Pure-Muscle Training Pipeline

Pure 299-muscle (`C_MODE = 0`) exploration from random weights struggles to discover coordinated multi-contact schedules (stepping, airborne flight, getting off the floor) because 299 coupled Hill-type muscles with passive tissue elasticity have an enormous nullspace. Every skill therefore follows one uniform **3-stage pipeline**:

### Stage 1 — Synergy Teacher (`105` Joint Targets + Stiffness, GPU PPO)
- Runs `scripts/train-human.mjs` in synergy mode (no `--muscle`), where the policy outputs target joint angles + a stiffness scalar that `human-muscle-teacher.js` converts to 299 muscle excitations inside the GPU physics step.
- Rapidly discovers gross contact timing, stride length, recovery steps, floor push-ups, and full `L0.00 → L1.00` disturbance curricula (shoves, slopes, rolling ship decks, turns, speeds).
- **Anatomy-Change Arm-Wipe Rule**: Whenever upper-body/shoulder anatomy changes, wipe all **66 upper-limb output rows** (`W3` and `b3` for joints `24..89`, `clavicle_l.elevate` through `thumb_03_r.flex`) on any pre-change seed checkpoint before fine-tuning. This eliminates 100% of old anatomical weight bias while preserving clean lower-body stepping.

### Stage 2 — 4-Round Blended-Action DAgger (`scripts/distill-human-muscle.mjs`)
- Initializes a **brand-new, random-weight** pure 299-muscle network (`383 → 256 tanh → 256 tanh → 299`, `C_MODE = 0`) — never inherits legacy biases from older muscle policies.
- Runs **4 rounds** of Blended-Action DAgger on CPU physics with Apple-Accelerate NumPy Adam (`--rounds=4 --episodes=40 --steps=260 --epochs=200`):
  - Steps the body with `(1 - α) * e_teacher + α * e_student` (`α = 0.00 → 0.35 → 0.70 → 1.00`).
  - **Always labels states with the exact 4-substep teacher average `eAvg`** (zero label shift between rounds).
  - Covers every operational condition for that skill (e.g. for `stand`: flat quiet, 70–180 N shoves, walk-to-stop braking, ±7° hill slopes, ±10° rolling ship decks; for `standup`: prone, supine, sitting, quadruped, deep squat, and mid-fall parachute catch).
  - Locks the observation normalizer (`obsMean`, `obsVar`, `obsCount`) cleanly from teacher + student visitations.

### Stage 3 — Pure 299-Muscle GPU PPO Polish (`scripts/train-human.mjs --muscle`)
- Fine-tunes the DAgger-initialized `C_MODE = 0` policy directly on the GPU (`4096` parallel bodies × `32` ticks, `100%` raw 299-muscle excitation control, zero teacher in the loop).
- Optimizes true metabolic efficiency (`--metab-scale=1.0`), smooth minimum-jerk activations, vestibulo-collic gaze stability, and full `L1.00` survival across the entire speed, slope, deck-roll, and shove envelope.

---

## 4. Biomechanical Transfer Sequence (Skill Dependency DAG)

Skills are trained in a strict **transfer order** so each family inherits the hardest physical primitives from its predecessors rather than getting trapped in local optima.

```mermaid
flowchart TD
    Walk["1. Walk (0.5-1.6 m/s)"]
    Stand["2. Stand (L1.00: quiet, shoves, braking, hills, deck roll)"]
    Run["3. Run (1.8-4.2 m/s)"]
    Sprint["4. Sprint (4.5-8.5 m/s)"]
    Crawl["5. Crawl (4-limb palm load-bearing)"]
    StandUp["6. Stand-Up (prone/supine/sit/mid-fall catch)"]

    Brace["7. Brace / Lean & Emotes"]
    Carry["8. Carry (6-19 kg payload)"]
    HaulTiller["9. Haul (60-210 N) & Tiller (40-155 N)"]
    Tools["10. Tool Use (hammer, axe, oar, spade)"]
    Climb["11. Climbing (ratlines, shrouds, ladders)"]

    Bow["12. Archery / Bows (150-250 N draw)"]
    Sword["13. Swordplay, Buckler & Boarding Combat"]

    Walk --> Stand
    Walk --> Run
    Run --> Sprint
    Walk --> Carry

    Stand --> StandUp
    Crawl --> StandUp

    Stand --> Brace
    Stand --> HaulTiller
    Brace --> HaulTiller

    HaulTiller --> Tools
    Carry --> Tools

    Crawl --> Climb
    HaulTiller --> Climb
    StandUp --> Climb

    Stand --> Bow
    HaulTiller --> Bow

    Stand --> Sword
    Sprint --> Sword
    HaulTiller --> Sword
    Tools --> Sword
```

### Phase 1 — Core Locomotion & Ground Recovery

| Order | Skill | Target Envelope | Warm-Start / Transfer Source | Key Biomechanical Priors & Notes |
|---|---|---|---|---|
| **1** | **`walk`** | `0.50–1.55 m/s`, turns `±60°`, `75 N` shoves | Fresh / arm-wiped synergy + `kin-ref` soft manifold prior | Root stepping prior: alternating single-support, heel-first strike, straight stance knee, grazing `3–9 cm` clearance, relaxed contralateral arm swing, `0%` flight, vestibulo-collic head stabilization. |
| **2** | **`stand`** | Quiet flat (`<=0.05 m`), `180 N` shoves, `0.35–1.40 m/s` braking, `±7°` hills, `±11°` rolling decks | **`walk-synergy` → `stand-synergy` → 4-rd DAgger → `stand-muscle`** | **Dynamic → Static transfer**: a pure static policy hits the `v = d_toe * sqrt(g/h) ≈ 0.45 m/s` no-step capture-point wall (`L0.36` ceiling). Inheriting Walk's stepping prior + capture-point `calm = exp(-16*spd²)*exp(-25*comOff²)` lets it take crisp 1–2 recovery steps on shoves/braking and snap back to rock-still quiet standing. |
| **3** | **`run`** | `1.80–4.20 m/s`, turns, `65 N` shoves | Arm-wiped `run-synergy` (or `walk-synergy`) → 4-rd DAgger → `run-muscle` | Introduces true airborne flight (`15–30%`), midfoot strike, `~85°` bent-elbow sagittal pump, and modest `5–10°` forward lean. |
| **4** | **`sprint`** | `4.50–8.50 m/s` (`MODE_SPRINT`) | **`run-synergy` → `sprint-synergy` → 4-rd DAgger → `sprint-muscle`** | Inherits Run's airborne flight & arm-pump rhythm; shifts to explosive forefoot/ball-of-foot push-off (zero heel-strike bonus), `30–50%` flight, high knee drive, `12–25°` forward sprint lean, `90°` cheek-to-hip arm pump, and low metabolic weight for peak anaerobic power. Runtime steps down `sprint → run → walk → stand`. |
| **5** | **`crawl`** | `0.25–0.55 m/s`, `±60°` steering | `crawl` synergy (auto-expanded `359 → 383` obs) → 4-rd DAgger → `crawl-muscle` | Placed **ahead of Stand-Up** so the rebuilt MRI scapula, deltoids, triceps, and wrists first learn clean, buckle-free flat-palm weight bearing and contralateral 4-limb gait. |
| **6** | **`standup`** | Prone, supine, sitting, quadruped, deep squat, and **mid-fall forward/side/back parachute catch** | `standup` synergy (or `crawl` + `stand` priors) → 4-rd DAgger → `standup-muscle` | Combines Crawl's palm push-off and hip tuck with Stand's upright balance; rewards reaching flat palms forward during mid-fall starts to cushion impact and protect the head before pushing up to quiet stand. |

### Phase 2 — Seamanship, Daily Work & Climbing

| Order | Skill | Target Envelope | Transfer Source | Why Here |
|---|---|---|---|---|
| **7** | **`brace` & `emote`** | Rolling decks `±14°`, `180 N` shoves, rail/counter lean, mast wrap, 10 social emotes | **`stand`** | Unlocks asymmetric upper-limb placement and external hand/forearm support on moving decks while keeping planted sea-legs. |
| **8** | **`carry`** | `0.45–1.25 m/s` carrying `6–19 kg` crate/barrel load | **`walk`** | Adds bimanual payload inertia and shifted center of mass to steady locomotion. |
| **9** | **`haul` & `tiller`** | `60–210 N` rope pull (`haul`), `40–155 N` lateral rudder load (`tiller`) on rolling decks | **`stand` + `brace`** | Teaches whole-body counter-leaning, strong scapular/trunk bracing, and bilateral grip under real external Newtons. |
| **10** | **`tools`** | Hammering, chopping, sawing, rowing/oar pull, digging/spade | **`haul` + `tiller` + `carry`** | Builds rhythmic ballistic swings and loaded tool pulls on top of already-solved force bracing and wrist alignment. |
| **11** | **`climb`** | Shrouds, ratlines, ladders, ship-side boarding nets, ledges | **`crawl` + `haul` + `standup`** | Vertical quadrupedal locomotion: merges Crawl's contralateral 4-limb coordination, Haul's bodyweight upper-body pull, and Stand-Up's high-knee step-up drive. |

### Phase 3 — Combat & Martial Arts

| Order | Skill | Target Envelope | Transfer Source | Why Last |
|---|---|---|---|---|
| **12** | **`bow` / Archery** | Native American & European bows, `150–250 N` asymmetric draw, steady aim | **`stand` + `haul`** | Combines Stand's vestibulo-collic gaze lock with Haul's high-tension asymmetric scapular retraction across the rebuilt shoulder girdle. |
| **13** | **`sword` / Melee** | Cutlass, rapier, dagger, buckler, guard, lunge, parry, riposte, `120–160 N` clash impulses on rolling boarding decks | **`stand` + `sprint` + `haul`/`tiller` + `tools`** | Capstone synthesis: explosive forward lunges (`sprint`), rolling-deck shove/step recovery (`stand`), rotational trunk whip & clash resistance (`haul`/`tiller`), and fast ballistic wrist alignment (`tools`). |

---

## 5. Hard-Won Operational Rules & Hyperparameter Discipline

1. **Never use aggressive `--std-to` while `L < 1.00`**: Linearly clamping `maxStd` downward during active curriculum climbing injects artificial KL spikes (`0.10–0.52`), causing adaptive-KL to slam `lr` down to `5.0e-6` (~70× slower). Keep `std` free (`--reset-std=0.14..0.22 --max-std=0.26..0.30` for synergy; `--reset-std=0.08..0.10 --max-std=0.14..0.16` for pure-muscle polish) until `L1.00` is locked; only anneal `std` gently in a final polish pass if needed.
2. **Respect `resume.lr` halving (`scripts/human-gym.mjs`)**: When launching a new curriculum leg with `--from=<ckpt>`, `human-gym.mjs` initializes `lrA = 0.5 * resume.lr`. If the source checkpoint finished at a tiny `lr`, explicitly reset `ck.lr` on a seed copy (e.g. `3.0e-4`) so the new leg doesn't crawl for 40 updates.
3. **Curriculum advancement timing**: `human-gym.mjs` holds `level` fixed for `upd < 30` (while initial staggered episodes clear) and steps `level += 0.04` whenever `succEma > 0.70` at each `--report=5` interval. Plan `--updates` accordingly: climbing `+0.60` in `level` requires at least `30 + (0.60 / 0.04) * 5 = 105` updates (use `130–160` for safety margin).
4. **Never gate static/standing rewards ahead of motion**: On locomotion tasks (`walk`, `run`, `sprint`), posture and gaze bonuses must be gated by `(0.06 + 0.94 * moveFrac)` so standing still never beats stepping. On `stand`, quietness penalties (`footEven`, `Q_STAND`, `qdBody`, `rate`) must be gated by capture-point `calm = exp(-16 * spd²) * exp(-25 * comOff²)` so dynamic recovery stepping is never penalized.
5. **macOS Metal GPU watchdog & power stability**: Always prefix GPU training with `caffeinate -i` and use `--minibatch=8192 --save=15`. If rendering 3D anatomy videos concurrently while GPU training runs, pass `--cpu` to `scripts/render-human-anatomy.mjs`.
6. **One clean change per experiment**: Never change anatomy, reward terms, and seed architecture blindly in one untraceable leap; test each change quantitatively before scaling up.

---

## 6. Canonical Validation, Archiving & Deployment Checklist

Every skill must clear all five checks before becoming gold:

1. **Quantitative Multi-Condition Sweep (CPU parity sim)**:
   - `walk`: 6-case sweep (`0.60, 0.90, 1.20, 1.45 m/s, +45°, -60°`), 0 falls, `0%` flight, opposite arm swing `>= 80%`, `0` clamps, head roll RMS `< 9°`.
   - `stand`: quiet flat (`<= 0.05 m` drift over 7 s, mean exc `<= 0.14`), `100–150 N` lateral & forward shoves, `0.5–1.0 m/s` walk-to-stop braking, `±6°` slopes, `±8°` rolling deck.
   - `run` / `sprint`: speed sweep across full range, positive flight %, contralateral bent-elbow pump, straight tracking, steady head.
   - `crawl`: straight + `±45°` steering, alternating hands-and-knees, head up looking forward, `0` face drops.
   - `standup`: prone, supine, sitting, quadruped, deep squat, and mid-fall parachute catch (zero face-plant, reaches quiet stand and holds).
2. **3D MRI Anatomy + Live 807-Muscle Visual Inspection**:
   ```bash
   node scripts/render-human-anatomy.mjs <skill> --weights=js/models/human-motor-<name>-best-weights.js --out=<artifact.mp4> [--cpu]
   ```
   Inspect both **3/4** and **head-on** views (and contact sheet) to confirm zero arm/abdomen clipping, natural shoulder contour, relaxed wrist/hand orientation, clean foot strike/clearance, and steady horizon-level gaze.
3. **Archive & Install Gold Weights**:
   - Archive `.ckpt.json` + `-weights.js` to the conversation scratch archive (`<skill>-muscle-gold-v6.*`).
   - Install into canonical `js/models/human-motor-<skill>-weights.js`.
4. **Pack, Build & Verify Live WebGPU Runtime**:
   ```bash
   node scripts/pack-human-policies.mjs
   npm run build
   node --test tests/crew.test.mjs tests/crew-solve-gpu.test.mjs tests/marine-life-gpu.test.mjs
   ```
   Verify in the live WebGPU browser (`http://localhost:8093/`) that crew and villagers load the packed `motor-policies.bin`, transition smoothly between skills, and produce zero WebGPU validation errors.
5. **Repository Hygiene**:
   - Remove intermediate scratch checkpoints (`js/models/.human-motor-*-v*-*`, `*-seed.json`, `*-init*`, `*-best-weights.js`) before committing so only canonical `js/models/human-motor-<skill>-weights.js` and `assets/crew/human-body/motor-policies.{json,bin}` are tracked.

## Biomechanical & Distillation Lessons Learned

- **Sprint vs. Walk Step Mechanics (`MODE_SPRINT`)**: In walking, step length equals touchdown foot separation (`footLead ≈ 0.65 m`). In adult sprinting (`5.5–7.5 m/s`), the foot must strike nearly under the center of mass (`passTarget = 0.58 m`, zero overstride braking) while the `1.5–2.0 m` step length happens ballistically during the `40–55%` airborne flight phase with `~90°` bent elbows, sagittal arm swing (`0%` chest crossing), and `45%` standing-start drive-phase lean (`maxFwdTilt = 0.58 rad`).
- **Action-Skill Distillation Centre Parity (`scripts/distill-human-muscle.mjs`)**: GPU synergy action teachers (`brace`, `emote`, `carry`, `haul`, `tiller`, `sword`) center `act = 0` around the target action pose on upper-body joints (`P_UPPER[j] > 0.5`) and `Q_QUAD` on `crawl`. CPU Blended-Action DAgger MUST mirror that exact per-joint centre, rolling-deck slope, and `OB_GOAL`/`OB_TIME` channels bit-for-bit so distilled pure-muscle students start GPU polish at `85–95%` pose accuracy rather than `Q_STAND`.
- **Critic Warmup on DAgger → Pure-Muscle PPO Polish**: A freshly distilled DAgger checkpoint has an untrained value head; always run `--critic-warmup=10 --lr=3.5e-5 --reset-std=0.07 --max-std=0.12 --levels=<task>:0.00` so the critic calibrates before any actor gradient step.
