# Handoff: human locomotion on the musculoskeletal body

## START HERE (2026-12-20, branch `musculoskeletal-gym`, HEAD f97e6d2e or later, nothing pushed)

Sections below are a dated log, oldest first; the last four (2026-12-19 onward) describe the present body. This
section is the state of play.

**Owner's standing rules.** Never push or deploy without being asked. Commits are approved ("commit and keep going").
Report measured numbers and what frames show; never call something anatomical or working without the checks below.
Tell the owner the expected motion and every paid/charged reward term before any round with changed rewards or a new
skill (unchanged rewards on a retrain need no new check-in). Quote noise-free results as the headline. Show the end
result and pay for it; never make the wanted posture the body's default. Bodies in the game will differ in size and
mass, so routes, leverage and mass come from each body's own bones, not typed constants.

**The body.** Every muscle line's route is solved round the real bones and read by both solvers as a length lattice.
Rebuild ONLY with `sh scripts/build-human-all.sh` (about 8 minutes; the body builder alone drops the routes).
Checks, all should be re-run after any body change:
- `node scripts/check-human-leverage-published.mjs` (15 of 19 against published measurements)
- `node scripts/check-human-muscles.mjs` (58 of 60 actions)
- `node scripts/audit-human-muscle-paths.mjs` (35 of 795 lines 5 mm+ in bone, wrist/ankle range ends)
- `node scripts/check-human-leverage.mjs` (strength and leverage across each bend)
- `node scripts/check-human-teacher-poses.mjs` and `check-human-teacher-gpu.mjs` (both: shoulder 5.8, elbow 5, hip 6,
  knee 0.3 deg), `check-human-body-gpu.mjs` (CPU/GPU <= 0.001 rad), `check-human-gym-parity.mjs`
- Look at any route: `node scripts/render-human-route.mjs "<muscle>" <joint> <degs> out.svg`
Open body faults are listed at the end of the 2026-12-20 "third pass" section. Do not change the body while a policy is
training on it: every body change invalidates the policies.

**Training.** Old policies do not work on the corrected body. Crawl retraining was started 2026-12-20 06:15 with the
approved crawl rewards (unchanged):
`node scripts/train-human.mjs --name=crawl --tasks=crawl:1 --levels=crawl:0.3 --max-std=0.18 --kl=0.03 --lr=2e-5 --lr-max=2.5e-4 --updates=600 --report=10 --save=10 --bodies=8192 --horizon=16`
(log: /private/tmp/claude-501/s/482426294399/scratchpad/human-c21.log; about 80 minutes; at update 7122 it was still at
level 0.30 with 0% passing, which is expected so early). It checkpoints every 10 updates to
`js/models/.human-motor-crawl-ckpt.json` (git-ignored) and writes `js/models/human-motor-crawl-weights.js`. If the
process died with the session, run the same command again: it resumes from the checkpoint (keep `--lr=2e-5` only for a
first start; a resume carries its own rate). Judge it noise-free:
`node scripts/render-human.mjs crawl --seconds=10 --seed=5 --level=0.7 --weights=js/models/human-motor-crawl-weights.js`
(old body result to beat: 5.0 m in 10 s, hands stepping alone 47%, opposite hand and knee together 45%).
Next: stand-up from crouch and squat, approved rewards unchanged, from `js/models/.human-motor-standup-best.json`
(`--name=standup --tasks=standup:1 --levels=standup:0.3 --max-std=0.15 --std-to=0.10 --std-over=150 --kl=0.03`, start
with `--lr=2e-5`). Rising from hands and knees needs a taught route with shown poses: bring poses and rewards to the
owner first.

**Uncommitted on purpose:** `js/models/human-motor-*-weights.js` (being rewritten by training; the committed ones are
old-body policies). Old-body backups: scratchpad `ckpt-crawl-oldbody-7102.json`, `human-motor-crawl-weights.oldbody.js`.
The scratchpad is temporary; nothing the repo needs lives only there except those backups and logs.

---

# Earlier log: torque-driven human locomotion (biped policy)

Last updated 2026-12-18 by the previous agent. Read this before touching `js/biped-*`, `js/crew-physics.js`,
`js/wgsl/crew-solve.js` or `scripts/train-biped-torque-policy.mjs`.

## 2026-12-18 (later): direction changed by the owner — read this first

1. **Train in waterworld's own GPU gym, one developmental stage at a time** (drag, crawl, rigid back, stand up,
   stand braced, stand, walk). The whole loop is on the GPU and verified:
   - `js/wgsl/biped-physics.js` + `js/biped-physics-gpu.js`: the 47-DOF solver as a compute pass. Check against the CPU
     solver: `node scripts/check-biped-physics-gpu.mjs` (agrees to ~6e-5 rad after 2 s, ten scenarios).
   - `js/wgsl/biped-gym.js`, `js/wgsl/biped-gym-tasks.js`, `js/biped-gym-gpu.js`: policy, PPO learner, scoring, episode
     restarts, observation packing, advantages. Learner check: `node scripts/check-biped-gym-learner.mjs`.
   - `js/biped-develop-policy.js` (one network, task one-hot, pelvis-frame observations, no gait clock),
     `scripts/train-biped-develop.mjs --stage=N` (about 110k body-steps/s), `scripts/render-biped-develop.mjs <task>`
     (CPU roll-out drawn as capsules), `scripts/biped-develop-tasks.mjs` (JS copy of the task rules).
   - Gym runs the contact solver at 4 active-set passes (game: 12); task outcomes unchanged down to 3.
   - Stage 1 (drag) passed on the reduced body. Stage 2 (crawl) first try piked and lunged; reward tightened; then stopped.
2. **Then the owner stopped training: the body must be a true musculoskeletal model, built from the game's own
   model** ("the whole point is skeleton and muscular structure and flesh"; "use the model from the game that is
   already built"). Facts found:
   - The game's built human = 93-joint crew rig + skinned (clothed) body surface + 206-bone skeleton mesh tagged per
     bone (`.tripo/skeleton-206`). The 206 bones are visual only and ride the rig. No joint axes or ranges in that data.
   - **No skeletal muscle data exists anywhere** (only 11 named facial muscles). The 47-DOF solver's "muscles" are
     per-joint torque generators; its flesh is 23 capsules; hands are rigid blocks.
   - An early JS builder (since replaced by `scripts/build-human-body.py`) measured bone and flesh volume per rig segment from those assets:
     63 segments (5 spine, 2 neck, head, clavicles, arms, 20 hand segments a side, legs, foot, toe ball).
     Known faults: volume shares must use a local apex per segment (origin-based shares are wrong), and the captain
     surface is clothed (116.8 L enclosed), so a bare body surface is needed for flesh.
   - Also owed whatever the body: the crawler used the backs of its hands (start pose left forearms un-rotated,
     no palm term in the reward, and the GPU port dropped the solver's back-of-hand force output).
   - **Owner's rule for the rebuild (2026-12-18):** model as itself everything that bears force, hinges or creates
     force (bone, cartilage, ligament, tendon, muscle); the rest of the body is mass and padding. Use the game's own
     built model; muscles etc. fetched from BodyParts3D with his go-ahead.
   - Done so far: `.cache/bodyparts3d-isa/isa_BP3D_4.0_obj_99.zip` (2,235 meshes: ~370 muscle meshes, 23 discs, costal
     cartilages, Achilles tendons, IT tracts, interosseous membranes, wrist retinacula, and the bare `skin` FJ2810; no
     joint ligaments, articular cartilage or menisci; missing muscles: latissimus dorsi, rectus abdominis, internal
     oblique, transversus abdominis, multifidus, quadratus lumborum, masseter, temporalis).
     `scripts/bodyparts3d_frame.py` rebuilds the skeleton build's BodyParts3D -> game T-pose maps (checked against the
     shipped skeleton: median 1.1 mm). `scripts/build-human-musculature.py` places 302 of 308 skeletal muscle meshes as
     504 lines of action -> `assets/crew/musculature/muscles.json`, picture `captures/musculature.png`.
     Known rough edges: some paths are wrong (e.g. soleus rest length 57 cm), via points near the shoulder kink
     because the T-pose arm is rotated from the scanned pose; no fibre/tendon lengths or forces yet.
   - **Body file built** (`scripts/build-human-body.py` -> `assets/crew/human-body/body-male.json`): 65 segments (the
     rig's joints; radius separate from ulna), 104 joint DOF + 6, joint centres/axes measured from bone shapes (ball fit
     to femoral and humeral heads, hinges through epicondyles/condyles/malleoli/metatarsal heads; ranges typed in),
     mass by filling the scan's bare skin (FJ2810 outer face, 72.6 L) with 8 mm cubes at tissue densities: 75.3 kg
     before scaling, shares close to De Leva; 272 skin contact points with tissue depth; 496 muscle lines in 285
     groups with fibre length/pennation (196 lines from a typed-in architecture table, rest 45% of length) and peak
     force from volume at 60 N/cm2; per-joint lumped discs, end stops and viscosity (derived, not measured).
   - **Solver** `js/human-body.js` (flat body table) + `js/human-body-sim.js` (CPU articulated-body solver, same
     contact law as the 47-DOF one; no joint motors: Hill muscles act through geometric moment arms with an implicit
     diagonal bound; `calibrateHumanBody` sets tendon slack so fibres are optimal in the anatomical posture).
     `node scripts/check-human-body.mjs`: passive body collapses and settles at exactly 1.00 x weight; 0.7 ms/step on CPU.
   - `node scripts/check-human-muscles.mjs`: moment-arm sign of 54 textbook muscle actions at the anatomical posture:
     47 right. Wrong: gluteus maximus (hip), semimembranosus and sartorius (knee), short head of biceps (elbow, 0 arm),
     clavicular and spinal deltoid (tiny arms), extensor carpi ulnaris. The game's skeleton has the ulna twisted a
     quarter turn with the forearm (palm-down rest pose); `Frame(physics=True)` keeps the ulna unpronated for
     force-bearing tissue, and radius.pronate zero = palm down, anatomical = -90 deg. That fixed all three triceps heads.
   - **Known wrong / not done:** the 7 muscle actions above (paths need wrapping around the joint, not straight via points); no self-collision of flesh;
     no named ligaments or articular cartilage (lumped per joint); 8 muscles absent from BodyParts3D; female body not
     built; no GPU port of this solver yet; gym policy/tasks still written for the 47-DOF body.
   - **GPU port done**: `js/wgsl/human-body-physics.js` (generated from the body's layout) + `js/human-body-gpu.js`;
     `node scripts/check-human-body-gpu.mjs [--bench=4096 --max-iter=4]`: tracks the CPU solver (first-tick joint
     difference ~5e-4 rad; light finger segments make it looser than the old body), 4,096 bodies ~69k body-ticks/s,
     8,192 ~97k (physics only, 4 solver passes).
   - **Policy definition** `js/human-policy.js`: 250 observations (pelvis frame), 285 muscle excitations out, mirror maps.
   - **Owner's steer (2026-12-18):** random muscle noise would just convulse; something must move the body through
     poses and put that into the weights ("exactly how yoga teaches movement"); pose libraries could come from yoga,
     martial arts, athletics, walking, crawling, rolling, tumbling. Tendons and ligaments are critical.
     -> `js/human-muscle-teacher.js`: asks each joint for a spring-damper torque toward a target pose and solves the
     least-effort bounded muscle excitations that give it through the real moment arms (coordinate descent, warm start).
     `node scripts/check-human-teacher.mjs`: no convulsing; weightless hold of the anatomical pose 4 deg off on the
     large joints, reach elbows/knees/hips 8 deg, standing posture 4 deg until it topples (no balance sense yet).
     Poor: arms overhead (20 deg), prone push-up (28 deg), and the fingers, which are left out of the demand and curl
     shut because forearm muscles recruited for wrist and elbow also close the hand.
   - Muscle data now: 312 muscles, 805 lines. Multi-tendon muscles get a line per tendon; 30 hand/wrist muscles are
     routed along the finger bones on the palm or back side as pulleys would hold them (rule-based); latissimus dorsi,
     rectus abdominis, internal oblique, quadratus lumborum and multifidus added from bony landmarks (authored).
     Wrist and finger joint centres measured from the hand bones. `check-human-muscles.mjs`: 53 of 60 actions right.
   - **Pose library (owner approved the download 2026-12-18):** `.cache/cmu-mocap/allasfamc.zip` (1.08 GB, whole CMU
     library, ASF/AMC; licence: may be copied, modified, redistributed). `scripts/build-human-pose-library.mjs` reads
     it and retargets each sampled frame (every 0.2 s) to the body's 104 joints by solving each segment's hinge angles
     against the CMU bone's rotation -> `assets/mocap/human-pose-library.{bin,json}`: 55,148 poses from 34 subjects
     (getting up, floor work, rolling, acrobatics, martial arts, climbing, everyday, walking, running); mean angle
     between captured and retargeted limb directions 7.2 deg. `scripts/render-human-poses.mjs <subject>_<trial>` draws
     them on the body's skeleton. No plain hands-and-knees crawl found by name; no yoga (owner's own spatial video).
     Fingers are driven only by CMU's single finger-curl bone. Root height is not stored (place by lowest contact).
   - **Committed 2026-12-18 on branch `musculoskeletal-gym`** (owner said "commit and keep going"; three commits).
   - After the commit: tendon slack is calibrated at a neutral half-curled body posture (not standing), and tendons
     are series-elastic (linearised: fibres take 1/(1 + 0.049*tendon/(0.6*fibre)) of any length change; line table
     slot 9, both solvers). `scripts/check-human-teacher-poses.mjs` on 40 library poses, weightless: spine 2.8,
     elbow/forearm 6.4, hip 9.6, knee 10.4, shoulder 18.7, wrist 18.7, ankle+toes 22 deg rms (toes extend 25 deg too
     far: no plantar fascia or working short toe flexors; wrist deviation one-sided; shoulder paths). GPU/CPU parity
     with the elastic tendon: <= 1e-4 rad at 25 ticks in all six scenarios.
   - Path points beside a bone end that have not passed that bone's joint now ride the segment before the joint
     (127 points; `build-human-body.py`). Muscle check 54 of 60 (gluteus maximus fixed). Teacher on 40 poses: spine
     2.8, elbow 6.1, shoulder 8.8 (was 18.7), hip 9.2, knee 12.4, wrist 19.6, ankle+toes 24.5 deg rms.
     Still wrong: semimembranosus and sartorius at the knee, short head of biceps (no elbow arm), spinal deltoid,
     latissimus abduction sign at arm-down, internal oblique.
   - **Ligaments** are passive spring lines (no fibres, slack at the neutral posture, rated tension at 6% stretch;
     line table slot 10 = 0); first one is the plantar fascia (heel -> under metatarsal heads -> toe bases), per the
     owner: "ligaments may act as springs, like the plantar". Toes still extend ~26 deg too far when the long toe
     extensors are recruited to dorsiflex the ankle (short toe flexors are weak in this data).
   - **Pose teacher on the GPU**: inside `js/wgsl/human-body-physics.js` (control `C_MODE = 1`: the control record's
     first NJ values are target joint angles, `C_STIFF` scales the springs; warm start in state `S_TEXC`). Lines are
     now grouped per muscle (`M_GRP`), teacher gains live in the body table (`M_TEACH`, written by
     `createMuscleTeacher`). `node scripts/check-human-teacher-gpu.mjs`: same errors as the CPU teacher on 40 poses
     (spine 2.8, shoulder 8.7, elbow 5.7, hip 9.1, knee 12.2, wrist 18.7, ankle+toes 21.5 deg).
     Plan: the gym's policy outputs target poses (plus stiffness) and this teacher is the muscle layer; distilling the
     teacher into network weights comes after, not before, RL works.
   - **Gym for the musculoskeletal body (committed 5b769600)**: `js/wgsl/human-gym.js` (`humanGymWgsl(model, spec)`:
     policy, backward, apply, task score/restart, observe, GAE, generated per body), `js/human-gym-gpu.js`
     (`createHumanGymGpu`), `scripts/human-gym.mjs` (page loop), `scripts/train-human.mjs --stage=N` (checkpoint
     `js/models/.human-motor-ckpt.json`, policy `js/models/human-motor-weights.js`), `scripts/render-human.mjs <task>`
     (CPU roll-out; bones black, muscle lines redden with activation, ligaments green; side and front view).
     Policy output = 104 joint targets (fraction of range either side of the anatomical pose) + 1 stiffness; the
     physics pass's teacher fires the muscles. `js/human-policy.js`: OBS 250, ACT 105, 157,533 weights. Scoring
     charges weight on the backs of the hands and pays for palms. Speed: 22k body-steps/s at 4096x32, 28k at 8192x16
     (the 811 muscle lines dominate; old body was 110k). Not yet done: gradient check of this learner against finite
     differences (the shaders are the verified 47-DOF ones with sizes substituted), CPU mirror of the task rules.
   - **Owner 2026-12-18 (late):** "training on lying face down on the floor is not helpful unless the body is trying to
     crawl" -> floor tasks now pay only for travel toward the goal (no pay for lying still or holding a posture).
     Stage 1 drag then passed in training (0.25 m/s by update 140) but the clip (`captures/human_drag.mp4`) is a
     wriggle with one leg kicking and 3% of weight on the palms: the reward gamed, not an arm pull.
   - **Owner 2026-12-18 (late):** keep iterating to teach the body to move like a human; use passes with different
     movement goals "like start and end" poses; enough of that gives a movement model (dance, jump, sprint).
     -> **Pose task** (task 7 `pose`): start in a pose of a CMU clip, goal = the pose that clip reaches 0.2-2 s later
     (gap grows with level); observation gains goal-minus-present joint angles, goal pelvis up vector, time left
     (OBS 359); in this task the action is a correction around the goal pose (action 0 = teacher drives straight to
     the goal); reward = resemblance of joint angles (teacher-steered joints) and pelvis facing; pass = came within
     0.10 rad + 30% of the starting distance after the movement's own time. Library goes to the GPU as one buffer
     (FA and its previous tick were merged into one buffer to stay at 8 storage bindings).
     `node scripts/train-human.mjs --tasks=pose:1 --std=0.08` (std 0.35 swamps the pose error).
     `node scripts/render-human.mjs pose --trial=140_01 --from=0 --gap=5 --chain=5 [--zero]`: blue ghost = goal pose;
     `--zero` = teacher alone. Teacher alone on 140_01 (getting up): stays prone while the goal stands up
     (errors 0.16-0.69 rad): joint-angle copying does not get off the floor; that is what the policy must learn.
     `train-human.mjs` now exits on any GPU error (`ref` is a WGSL reserved word).
   - **2026-12-19 night: pose task made physical, and a body defect it exposed.**
     - Library now carries the pelvis track (`scripts/build-human-pose-library.mjs`, stride NJ+7: angles, quaternion,
       position; height grounded per clip and never under the ground). `js/human-pose-library.js` packs the GPU
       records (adds joint rates, pelvis velocity, height, clip remainder, floor-first order). Episodes start with
       the capture's velocities; error = joint rms (teacher-steered joints less toes and wrists) + pelvis tilt +
       height; episode ends ("fell") when the pelvis strays 0.25 m / 0.5 tilt beyond where it began; pass = within
       0.15 + 30% of the starting distance. Level 0-0.5 raises the start-pose pelvis ceiling from 0.30 m (floor) to
       all; 0.5-1 lengthens the goal gap to 2 s.
     - Owner asked what the blue figure was and why it had no head / was not the real body: the goal pose is now
       drawn as the whole body (bones, muscle lines, collision skin spheres) in blue; no circle heads. Clarified to
       him: drawings are diagnostic; training uses the scan's mass and the 272 skin contact spheres.
     - **Defect found:** floor/sitting poses sprang apart: ~1000 N.m passive hip torque at a sitting hip angle.
       Causes: hamstring belly points pinned to the pelvis 13 cm under the hip (nearest-bone rule), a semimembranosus
       slip ending on the femur, tendon slack set at one posture only. Fixes (`scripts/build-human-body.py`: points
       beyond their bone's end ride the next segment; slips ending on a bone the muscle merely passes are dropped,
       long limb bones only; `scripts/build-human-muscle-reach.mjs`: each line's 99th-percentile length across the
       library is written as `reach`; `calibrateHumanBody` makes the tendon slack enough that fibres are <= 1.3
       optimal there, 231 lines eased). **Order of builds: build-human-body.py -> build-human-pose-library.mjs ->
       build-human-muscle-reach.mjs.** Passive hip torque now: seated 2, long sit 19, deep squat 16 N.m. Teacher on
       40 poses: spine 2.7, shoulder 9.9, elbow 6.2, wrist 19.2, hip 4.4 (was 9.2), knee 3.2 (was 12.3),
       ankle+toes 22.1 deg. Muscle actions still 54/60. GPU/CPU parity <= 6e-5 rad at 100 ticks.
     - Teacher alone (no policy): standing topples forward as a plank in ~1.6 s; sitting poses tip over; 18-20% of
       floor-level episodes end in a "fall". Balance is what the policy must add.
     - Learner check for this body: `node scripts/check-human-gym-learner.mjs` -> worst relative gradient error 0.0002.
     - What did NOT work (do not repeat): (1) pose reward = absolute closeness: flat at ~18% pass for 100+ updates
       (the pay mostly reflects which pose pair was drawn) -> now pays for closing distance each tick; (2) floor
       poses first: stuck, because joints stop short for muscle reasons, not control (over-commanding targets or
       stiffness changes nothing: joints 0.16 rad off either way; worst: shoulder 20-30 deg, hip flex 13);
       (3) capping the teacher's torque demand at what muscles can give: shoulders 10 -> 22 deg, reverted;
       (4) exploration std 0.07: KL-limited steps become tiny; 0.15 works; 0.35 swamps the pose error.
       Teacher faults seen: demand on weak directions (foot inversion asked 287 N.m, ~11 available) and excitation
       chatter (exc 0.01 while activation 0.66).
     - **What works:** all poses (`--levels=pose:0.5 --level-min=0.5 --std=0.15`): falls 75% -> 61%, passes
       18% -> 34% in 380 updates (slow, steady). Adding the stand task to the same network (`--tasks=stand:0.5,pose:0.5`,
       resumed): **stands** — time upright 1.7 s -> 7.6 s of 8 in ~170 updates, then survives pushes to level 0.56
       (~110 N) at 82-87%. Clip `captures/human_stand.mp4`: upright 8 s, pelvis 0.95 m, feet 1.0 x weight.
       Pose task meanwhile ~55% fall / 37% pass; `captures/human_pose_walk.mp4`: from a walking pose it still pitches
       forward onto its face within a second.
     - Chained goals (written, next run): above level 0.5 a pose episode follows 1..25 goals of the clip on the
       capture's clock (`E_GOALX/GOALZ/SPEED/STARTDIST` reused as goal index, gap, goals left, switch tick).
   - **2026-12-19 small hours.**
     - **Learner fault found and fixed:** a body whose state blew up for one tick gave a non-finite observation; the
       value network took it and went non-finite for good; the policy then got no signal and drifted (standing
       87% -> 45%, log shows kl ~0 and lr at its ceiling). Guards now on observations, values, returns, advantages
       and the normaliser; the loader re-initialises a non-finite value network and holds the policy 10 updates;
       `adv=` in the log line is the advantage spread (NaN = this fault). Difficulty levels no longer move in the
       first 30 updates after a start; the learning rate is saved in the checkpoint and resumed at half (a restart
       at the default 3e-4 knocked standing from 55% to 0%).
     - Walking: single goal + hold is ill-posed on a mid-stride pose (nobody can hold one) -> chains: above pose
       level 0.5 an episode follows 1..N goals on the capture's clock and is judged as it arrives at the last
       (`--pose-subjects=7,35,69,16 --levels=pose:0.6 --level-min=0.6` = walking clips, chains up to ~2.4 s).
       With the 50 Hz teacher: 25% pass / 57% fall -> 43% / 44% in ~900 updates, then flat. Clip: follows three goals
       (0.6 s), then both feet stay planted while the goal's leg swings, and it tips forward.
     - **Teacher now runs every physics substep (200 Hz)** on GPU and CPU (`stepHumanControlTeacher`). At 50 Hz its
       damper was unstable on light segments (15% of muscle commands jumped by over half each tick). 40 weightless
       poses: ankle+toes 22.1 -> 2.1 deg, knee 3.0 -> 0.6, hip 4.4 -> 3.9, elbow 6.2 -> 4.6, shoulder 9.4, wrist
       16.2; walking clips teacher-only: legs 13.1 -> 9.4 deg off. Gym speed 23k -> 19k body-steps/s.
       Policies trained on the 50 Hz teacher do not stand on the 200 Hz one without retraining.
     - Tried and rejected for the teacher (measured worse or no gain): capping demand at muscle capacity; softer
       springs on joints weak one way (ankle sagged); side axes weighed less in the muscle solve (shoulder 10 ->
       25 deg); goal joint rates in the damper (no change).
     - **Muscle defects seen at a walking instant (not fixed):** tibialis anterior saturated yet gives ~22 N.m of
       dorsiflexion (moment arm ~1.9 cm; real ~4) -> foot drop; gluteus maximus 553+444+312 N at ~2.5 cm = ~25 N.m
       of hip extension (real: well over 100); long head of biceps femoris working at a quarter of its peak force.
       These limit push-off and swing; they need path/volume work in `build-human-musculature.py`.
     - **On the 200 Hz teacher (walking clips, chains to 2.4 s, stand 25%):** standing relearned in ~200 updates
       and reached the top push level (L1.00, ~180 N) at 60-69%; chains 38% pass / 49% fall -> 53% / 23% in ~900
       updates, then level. Clips (`captures/human_pose_walk_<trial>.mp4`, policy = scratch walk6-end): 16_15 stays
       upright all 3.5 s but shuffles on the spot while the goal strides off; 69_01 follows 1.5 s then falls;
       35_01 falls at ~1 s. Common failure: the swing leg does not step out.
     - Therefore travel is now scored: the goal's pelvis velocity (its own frame) is in the observation (the three
       goal-direction slots) and its mismatch (0.3 per m/s) is part of the pose distance; pass = within 0.20 + 30%
       of the starting distance. `--levels=pose:0.7 --level-min=0.7` gives chains to ~4 s. First reading: 17% pass,
       29% fall.
     - Run recipe now: `node scripts/train-human.mjs --tasks=stand:0.2,pose:0.8 --pose-subjects=7,35,69,16
       --level-min=0.7 --updates=450 --report=10 --save=20 --bodies=8192 --horizon=16` (resumes
       `js/models/.human-motor-ckpt.json`; ~50 min per 450 updates at 19k body-steps/s). Render:
       `node scripts/render-human.mjs pose --trial=69_01 --from=3 --gap=1 --chain=14` and `... stand --seconds=8`.
     - **State at 07:45 on 2026-12-19.** Best checkpoint = end of the first travel-scored stretch (update 3460):
       live in `js/models/.human-motor-ckpt.json` and `js/models/human-motor-weights.js` (neither committed; copy
       `captures/human-motor-weights-0650.js`). Training figures: stand L1.00 (~180 N pushes) 63%; walking chains to
       4 s with travel scored 22% pass / 22% fall. Clips: `captures/human_stand.mp4` (upright 8 s),
       `captures/human_pose_walk_16_15.mp4` (upright 3.5 s, carries 0.44 m on its starting momentum, then stops at
       ~0.02 m/s while the goal walks at ~1.1 m/s), 69_01 (stays put), 35_01 (0.9 m in the first second, then down).
       **It does not step.** Tried last: fall cost 1.5 + travel weight 0.6 -> no more travel, more falls, standing
       63% -> 25% in 350 updates; reverted.
     - Candidates for why it will not step, none tested: (a) hip extension and dorsiflexion leverage (muscle
       defects above); (b) the teacher's error on walking legs is still 9 deg with no policy; (c) episodes start
       mid-stride with momentum but the policy has never been made to produce a step from rest; (d) one 256x256
       network for stand + all walking at 19k steps/s may simply need days, not hours.
   - **2026-12-19 morning, owner: "fix the muscles"; and "when the body tries to step the head flips back; it has
     not learned to use abs and neck to compensate".**
     - `node scripts/check-human-strength.mjs [--muscles=<joint>]`: peak isometric torque each way per main joint
       (standing posture) beside rough human figures (those typed from memory; the posture is the worst case for
       the elbow). Found: mesh volumes are unsound for size (20.8 L in all against ~28 L; gluteus maximus 44% of a
       real one, long head of biceps femoris 237%, paraspinal and neck muscles slivers).
     - `scripts/human_muscle_strength.py`: peak force for 93 muscles a side copied from fetched tables (Rajagopal
       2016 legs; Holzbaur 2005 via Saul 2015 arms; Kamibayashi & Richmond 1998 neck PCSA; Christophy 2012 trunk
       PCSA; 60 N/cm2). `build-human-body.py` applies it after its path rules; lines keep their mesh shares.
     - Spine and neck joint centres now measured: disc between the vertebral bodies (front two fifths of each
       vertebra); head joint on top of the atlas. The rig's neck pivots sat 2-3 cm back in the arches, so the neck
       extensors had no leverage and semispinalis capitis flexed. Strength after both: hip flexion 111 / extension
       189 N.m (was 95 / 131), knee 117 / 245, dorsiflexion 60, lumbar flexion 172 / extension 242 (was 146), neck low
       flexion 23 / extension 54 (was 51 / 16), neck high 10 / 23 (was 44 / 4), head nod 2 / back 43.
       Still weak: shoulder extension 18 N.m (latissimus and posterior deltoid paths), elbow flexion 27 at full
       extension, head nod forward 2. Teacher on 40 poses: shoulder 7.7, elbow 5.5, hip 3.9, knee 0.6, ankle+toes
       1.5, wrist 17.3 deg. Muscle actions 54/60 (same six). GPU/CPU parity holds.
     - Build order unchanged: body -> pose library -> muscle reach. Policies from before this change need retraining.
   - **2026-12-19 later (owner steering live).**
     - Corrected body: the old policy stood at once (98% at L0.58); walking chains 21% pass / 19% fall.
     - Owner: train **one foot then the other** as a step toward walking -> task 4 `onefoot` (was `braced`): lift
       schedule in the episode record (GOALX = foot to lift, GOALZ = next change tick, STARTDIST = next foot), fading
       brace + harness on the pelvis (gone at level 0.6). First version set the lifted pose as the muscle layer's
       default: owner: **"If you lift its leg for it, it will not learn; you need to show it the end result, and
       reward the end result."** -> rule now for every task: the default target stays plain standing; the wanted
       posture goes in the observation (the pose block: goal minus present angles) and the pay is for the end
       state. (The pose-following task still centres actions on the goal pose: same crutch, not yet removed.)
       One-foot under that rule: 0% after 40 updates, then stopped for crawling.
     - Owner: **crawl first, per the original plan.** Found: (1) "backs of hands" in my reports was a bookkeeping
       fault (fingertips and hand edges counted as dorsal; fixed in `js/human-body.js`: only normals pointing dorsally
       are back); (2) the hands-and-knees start had the wrists 10 cm off the floor (this body's arm is 0.46 m
       shoulder to wrist; hips stand 0.50 m on the knees) -> solved start pose in `poseQuadruped` (pitch 1.75, thigh
       1.31, calf 1.67, arm forward 1.00, elbow 0.05, pronate -0.41, wrist -1.5; wrist extension range now 90 deg).
       Hold test (`render-human.mjs crawl --zero --hold`): holds 4 s, palms 0.30 x weight, backs 0.01.
       Crawl reward: joint likeness to the shown posture + up on hands and knees + travel on hands and knees.
     - Training crawl beside stand wiped out standing within ~50 updates both times (shared 2x256 network).
       Now crawl alone (`--tasks=crawl:1 --reset-std=0.3 --kl=0.05 --lr=3e-4`): return 1.0 -> 7.5 in 110 updates;
       the clip still drops to the floor in the first second. Standing policy is safe in scratch
       `ckpt-m1-partial.json` / committed weights at 678d7509 (older body) -- retrain standing after crawl.
     - **Owner's direction on the model:** one large motion model covering everything, not a policy per pose; at
       least the size of professional robotics motion models (the game's limit is the body physics, not the
       policy); room for manual dexterity, and facial expression and speech may belong in it too. Plan stated to
       him: small specialists per skill as teachers, merged into one large goal-driven model (~3x1024), every skill
       expressed as a shown goal, trained interleaved. Not started.
     - Owner wants in-game screen reels later (needs the musculoskeletal body in the game runtime driving the crew
       skin; `scripts/capture-biped-clips.mjs` is the earlier agent's capture script) and prefers the line-drawing
       clips for diagnosis.
     - `--kl=<target>` and `--pose-subjects=` are launcher options; `--level-min` applies to the pose task only.
   - **2026-12-19 midday: IT CRAWLS.** Crawl specialist (crawl alone, `--kl=0.05 --lr=3e-4`, std 0.18-0.3):
     training 99% pass at 0.23 m/s, 0% ending on the floor; clip `captures/human_crawl.mp4` (CPU path, mean
     actions): 2.0 m in 8 s on hands and knees, trunk level, head up, palms loaded; gait untidy (a leg trails at
     times, veers a little). Weights: `js/models/human-motor-crawl-weights.js` (copy at that point); the tracked
     `human-motor-weights.js` is whatever the last run saved.
     What it took, in order: wider exploration and bigger steps (std 0.3, kl 0.05) once standing was no longer in
     the mix; travel paid only on hands and knees (it had been diving for distance); a try ends only after 0.8 s
     down (owner: "unless it just taps the floor and manages to get up again"); first speed target 0.2 m/s
     (0.5 was met by lunging); and **a bug**: the shown-goal block of the observation was zeroed after being
     written on the GPU, so crawl and one-foot never saw their goal in training while the CPU clip path did
     (clips collapsed, GPU held). `node scripts/check-human-gym-parity.mjs crawl` now compares the two tick for
     tick (identical at tick 0; fingers aside they stay close); `train-human.mjs --eval` runs mean actions
     without learning. Finger and thumb joint angles/rates are no longer observed (uncontrolled, they rattle
     differently on CPU and GPU). The one-foot runs before this fix were blind to their goal: redo.
   - **Crawl with turning (afternoon 2026-12-19).** Owner's priorities: balance, crawling forward, turning when
     intended; he saw a crab walk; "a little sideways drift while trying to figure out how to move is okay"; and
     the hands prop on the heel of the palm with the fingers in the air.
     Scoring now: travel counts head first (velocity along the pelvis's long axis) times heading-to-goal squared;
     heading itself paid; sideways drift free under 0.15 m/s; knees under hips; alternating limbs; a flat
     weight-bearing hand (minor term). Clips (`captures/human_crawl_turn0.mp4`, `_turn50.mp4`, level 0.7):
     straight 3.7 m in 10 s; goal 50 deg to the side: faces it within 8 s (50 -> 23 -> 9 -> 2 deg) and covers 2.9 m.
     Training: 87-99% pass, level ~0.76, none ending on the floor. Weights `js/models/human-motor-crawl-weights.js`.
     **Hands not fixed:** wrist stays at its 90 deg limit, fingertips 3-5 cm above the wrist under load.
     Renderer fault found: it stepped the body one tick with no muscles before the policy (training never does),
     which was enough to drop this policy off its hands and knees: now `sim.kinematics(st)` only. So the policy
     is fragile to a 20 ms sag: robustness (start-state noise, pushes) is owed.
     `render-human.mjs crawl --turn=<deg> --level=<l> [--hands]`.
   - **Hands and crawl gait (2026-12-19 evening).**
     - Owner: fingers should bear on the ground; "arched fingers isn't the end of the world; walking on fingertips
       would be weird"; reward not moving both arms together, ideally alternating in rhythm with the knees.
     - **Finger tendons re-routed** (`build-human-musculature.py` ROUTE): three points a bone (just past the near
       end, mid-shaft, over the far head) instead of two far from the joints (a flexor's pull reversed as a knuckle
       bent); two wrist retinaculum points 1 cm either side of the wrist instead of one at the joint (extensor
       leverage vanished on a flexed wrist and it ran to its stop); flexor digitorum superficialis routed.
       `HB_MAX_POINTS` 20. Fingers now under the teacher (`js/human-muscle-teacher.js`): spring = real leverage /
       0.35 rad, error weight a twelfth of a large joint's. `node scripts/check-human-fingers.mjs`: opens flat from a
       fist, wrist held within 9 deg; closing reaches only ~35 deg of 69 at the middle joints (grip not there; no
       lumbricals/interossei in the data). Teacher on 40 poses: wrist 19 -> 2.9 deg, elbow 6 -> 4.0.
       Finger joints are still not observed by the policy.
     - **Crawl gait.** The body hobbled: leading hand never changed (right hand 18-20 cm ahead, left knee 11-12 cm
       ahead on average). Did NOT work: a bonus at the moment the lead changes (never fired); pay for hands moving
       relative to each other (a shuffle earns it); a charge on the one-sided average lead alone (1 cm in 120
       updates). Worked: travel pay multiplied by `taking` = 1 - 0.75 x (one-sided average lead / 12 cm).
       Now (`captures/human_crawl.mp4`, level 0.7): 3.9 m in 10 s, leading hand changes 17 times (1.7/s), mean
       lead hand 1 cm / knee 3 cm, both hands up 9% of the time; only 6 of 17 change-overs with the opposite knee
       leading (diagonal coupling weak). Hands: heel of the palm down, fingers arched with tips down.
       Training: level 1.00 with shoves, 99% pass, 0.36 m/s. `render-human.mjs crawl` prints the gait figures;
       `--hands` prints wrist/finger angles and heights. Weights `js/models/human-motor-crawl-weights.js`.
     - End of that run (update 6550, saved as `js/models/human-motor-crawl-weights.js`): training 100% pass at
       0.43 m/s, level 1.00 with shoves; clip 4.8 m in 10 s, leading hand changes 21 times (2.1/s), 14 with the
       opposite knee leading (was 6 of 17 an hour earlier), mean lead hand 0 cm / knee 2 cm, both hands up 9%.
       No training is running. Next agreed in outline: standing up from hands and knees as the next specialist,
       then one-foot balance (redo: its earlier runs were blind to the goal), then the merged large model.
   - Next: (1) hand: finger extensors/intrinsics so the hand can open against the flexors; shoulder paths; the 7 wrong
     actions. (2) Teacher on the GPU (inside the physics pass, using its moment arms) with a target-pose control mode.
     (3) Pose library: CMU mocap (crawl, roll, tumble, martial arts, walk) retargeted to the 104 joints -- needs the
     owner's OK to download; yoga from his own spatial video. (4) Train the motor network to reproduce the teacher
     across poses, then stage tasks choose poses. (5) Gym tasks/scoring for the new body; clips drawing bones+muscles.

## Goal (from the user)

Characters move like real people with no animation clips: a neural policy outputs joint targets for a
47-DOF Featherstone body (plus 44-DOF hands), driven by PD muscle torques and real foot/hand contact physics.
Commands ("walk there", "turn", later "sprint", "get up") should be solved by the policy, not keyframed.
Target is a body that would move this way if it were a real robot with human bones and flesh. Eventually: 20 mph sprint.

## How the user wants to work (important)

- **Report honestly.** Do not call results "natural", "genuine", "clean", etc. when the character looks wrong.
  The user called this out explicitly. Give measured numbers plus what you actually see in frames.
- **One training round, then show results** (clips plus numbers). Don't chain rounds silently.
- **Look at the actual rendered frames** (contact sheets from the mp4) before claiming anything visual.
- **Never deploy or commit without explicit approval.** Nothing from this work has been committed or deployed.
  Live prod is still `v1.0.1305`.
- Follow `AGENTS.md` (GPU rules, `npm run build` after editing `js/`, fix things architecturally).
- The user recorded iPhone spatial video of themself (`assets/mocap/spatial-human-ref-01.json`, already
  processed into per-clip stats). Use it as reference targets. It contains `walk_side`, `walk_front_back`,
  `stand_quiet` (contaminated by a floor get-up), `floor_getup`, `jump`, `sea_sway`, `sprint_drive`.

## Current state (uncommitted working tree)

Modified: `js/biped-getup-policy.js`, `js/biped-torque-controller.js`, `js/biped-torque-policy.js`,
`js/biped-torque-sim.js`, `js/crew-physics.js`, `js/crew-solve.js`, `js/hand-torque-sim.js`,
`js/models/human-biped-torque-weights.js`, `js/wgsl/crew-solve.js`, `scripts/train-biped-torque-policy.mjs`,
`tests/biped-torque-locomotion.test.mjs`, `.gitignore`, built `docs/*`. New: `assets/mocap/human-locomotion-cycles.json`,
`scripts/capture-biped-clips.mjs`, this file.

Note: `docs/index.html` was built *before* the last training round. Run `npm run build` before testing in the browser.

### What works now
- **Rendering rig fixes (keep these):** hands, fingers and limb twist on the GLB skeleton now match the physics
  bodies exactly (GPU `js/wgsl/crew-solve.js` and CPU `js/crew-physics.js`, verified to 5e-6 on Metal).
  - Hands use the exact Featherstone hand quaternions (payload slots 61..68). Palms go palm-down on push-ups.
  - Upper arm and thigh quaternions added (payload 87..102). `CREW_SOLVE_OP.torquePose` is now **13 ops / 103 floats**.
    This removed 39–128° of limb twist error.
  - Finger axes fixed in all three places: curl about local +X, splay about local ±Z, thumb curl about ±Z and
    opposition about +X, metacarpal cup about ∓Z. Previously fingers bent sideways and splay spun them.
- **T. rex arms are gone.** Standing elbows are about 22°, arms about 15° out from the body.
- **Arms swing forward and back while walking** (shoulder −14°..+13°, arm/leg opposition about −0.55..−0.6).

### What is still wrong (measured, saved weights = last run's update 60, eval 239.21)
1. **Turning is far too slow.** About 0.13 rad/s when 0.75 is asked for (game controller gets about 0.38 at a 0.95 command).
   A 90° turn takes about 4.5 s, so the captain walks straight off the Lisbon quay ledge in captures.
2. **Standing knees locked straight** (0°). Spatial clip shows a soft bend.
3. **Walk knee bend too shallow:** up to about 37°, versus 66° in the spatial clip.
4. **Duck-footed toe-out:** both hips rotated outward 13–25° at all times.
5. **Floor get-up regressed:** gets to standing, then falls backward after handing off to the walking policy.
   Round 2 stood up in 6.4 s.
6. Unit tests: `node --test tests/biped-torque-locomotion.test.mjs` gives **12/15**. Failing: run arm opposition
   (−0.58 vs −0.60), `male_prone` self-righting, `foredeck_8deg`.
7. Running and sprinting are on hold. The top sprint was about 8 mph.

## Root causes found (don't rediscover these)

- **T. rex arms:** a kinematic "hand near hip" penalty (`penL/penR`) was escaped by lifting the hands or parking
  them behind the hips, and the checkpoint scorer only rewarded backward arm swing. Both are removed.
  Arm/torso overlap is now handled only by the physical self-collision force.
- **Arms parked behind the hips:** with arms held about 5° out from the body, a forward swing presses into the
  hip/thigh capsules (40–90 N), while a backward swing doesn't. At 14° or more there's no contact. The target is
  now the spatial clip's ~16–18° (floor 0.22 rad).
- **The policy gets stuck in habits.** Reward tweaks alone didn't move arms that had settled into a bad posture
  (the reward was already measured to prefer the correct pose by about +6 per step). Clearing the arm output rows
  (`--reset-arms`) is what worked. Expect the same for other stuck joints.
- **Rushed curriculum:** sprint and storm decks were trained before relaxed walking existed. `--phase=walk` now
  restricts training to standing, walking at 0.9–2.15 m/s, and a light jog.
- **Turning:** the physics allows about 0.9 rad/s (a scripted stance-phase hip-yaw sweep proves it). The policy
  never learned it: the walking mocap has no turns, and early turn attempts fell, so "don't turn" became the
  stable choice. Left/right mirror signs and observations were checked and are correct.
  The last run added a training-only turning reference (`turnA = 0.24 * cmdYawRate`, hip yaw `+turnA*cos(phase)`
  on both legs) plus a toe-out penalty. Turning rose to about 0.25–0.33 rad/s late in that run, but those
  checkpoints weren't saved: the scorer's `turnR` test runs at 3.4 m/s (barely trained in the walk phase) and
  deck standing regressed.

## Round 6 (2026-12-18, later session): no gain, and why

Trainer now has (uncommitted): `--phase=walk` scorer turns at walking speed (`turnL` 1.6 m/s +0.75, `turnR` 1.3 m/s −0.75),
a timed game-style 90° turn (`t90` in the report, 8.0 s = never finished), and a turn curriculum
(`--turn-level`, log key `trn=level/tracking`). One 2000-update round from the saved weights: nothing beat the
baseline (eval 245.38), so the weights file is unchanged. Turn tracking fell to about zero even at ±0.25 rad/s commands.

Measured cause (scripts were throwaway; method below):
- **The gait does not follow the gait clock.** At 1.5 m/s the clock runs 1.00 Hz, but the left foot touches down
  about 3.5 times per second (down 0.16–0.26 s, 0.25–0.5 m between touches, foot origin never above ~5 cm).
  Left-minus-right contact averaged by clock-phase octant is flat (|value| ≤ 0.4, locked would be ±1).
- So every phase-keyed reference (the `turnA * cos(phase)` hip-yaw sweep, and the mocap leg targets) lands at
  arbitrary points of the real stance. Forcing that sweep onto the hip targets by hand (policy otherwise
  unchanged, hips first set to neutral) gives at most 0.08 rad/s; added on top of the policy's own output, 0.03.
  The "scripted sweep proves 0.9 rad/s" claim above was not reproduced.
- Hip-yaw action sits at about +0.47 on both sides (targets ~15° outward): that is the toe-out.
- Not yet tried: a turn reference keyed to the real stance foot; a reward that enforces one touchdown per foot per clock cycle.

## Recommended next steps (agreed direction, not yet done)

1. In `--phase=walk`, make the scorer's turn tests use walking speed. Add a game-style "walk then turn 90°" test
   that measures time to finish the turn.
2. Turn curriculum: start with gentle turn commands and raise them as success improves.
3. Run one longer round (about 2000 updates, about 25 min) and show clips.
4. Then: standing knee bend about 15°, walk knee bend toward 66°, fix the get-up handoff. Only after that move to
   running (`sprint_drive` spatial stats exist) and sprinting.

## Commands

```bash
# Train (resume current weights, walk phase). Add --reset-arms to clear the arm output rows.
node scripts/train-biped-torque-policy.mjs --resume --phase=walk --updates=700 --workers=14 --stage=0.85 --std=0.15 --lr=2.2e-4 \
  && rm -f js/models/.biped-torque-ppo-ckpt.bin
# Each 700-update run takes about 9–10 min on 14 workers. The best-scoring checkpoint is written to
# js/models/human-biped-torque-weights.js. Always delete the .ckpt.bin afterwards (a stale one is preferred on --resume).

# Tests
node --test tests/biped-torque-locomotion.test.mjs
node --test tests/crew.test.mjs
WEBGPU_BACKEND=metal CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node --test tests/crew-solve-gpu.test.mjs

# Build, then record clips (walk/run + collapse/get-up) into ./captures
npm run build
node scripts/capture-biped-clips.mjs captures r5
ffmpeg -y -loglevel error -i captures/r5_gait.mp4 -vf "fps=2,scale=320:-1,tile=4x3" -frames:v 1 captures/r5_gait_sheet.png
```

Training log line keys: `stand ... kn/sp/el/sr` = knee, shoulder pitch, elbow, shoulder roll (degrees);
`walk ... kn a..b / sh a..b / el / sr / r` = knee range, shoulder pitch range, elbow range, max shoulder roll,
arm/leg opposition; `turnL ... y` = achieved yaw rate for a 0.75 rad/s command; `gate` = live runtime regression gate.

## Key files

- `js/biped-torque-sim.js`: Featherstone body, joint specs/limits/muscle strength, contacts, self-collision capsules.
- `js/biped-torque-policy.js`: observation packing, mirroring, base posture (`bipedSpinalCpgQ`, arm rest pose
  from the spatial clip), action scales.
- `js/biped-torque-controller.js`: runtime controller used by the game. Payload layout is documented above
  `packBipedTorquePosePayload`.
- `scripts/train-biped-torque-policy.mjs`: PPO + AMP trainer. Reward is `computeBipedReward`; checkpoint
  selection is `evaluateDeterministic`; `--phase=walk` curriculum is in `startEpisode` and the command switches.
- `js/wgsl/crew-solve.js` `torquePose` and `js/crew-physics.js` `applyBipedTorquePose`: GPU/CPU pose of the
  GLB skeleton from the physics payload (must stay in parity).
- `assets/mocap/human-locomotion-cycles.json` (walk/run/sprint cycles) and `assets/mocap/spatial-human-ref-01.json`
  (user's spatial clip stats).


## 2026-12-19 — Muscle-route audit: the lines of action are NOT anatomical (owner's finding, measured)

Owner: "the failure to take leverage into account is why the body was too weak to learn to stand. audit all muscles
that they and/or their tendons track the actual routes." And: bodies in the game differ in size and mass, so shape and
mass must come from each body's own bones, never typed constants.

`scripts/build-human-bone-occupancy.py` (signed distance to the BodyParts3D bones per segment, 3 mm) and
`scripts/audit-human-muscle-paths.mjs` (every line, every joint it spans swept through its range). The test checks
itself: 298 of 298 known-inside points read inside in a bent posture; 1512 of 1580 line ends lie on bone.

Result on the body as trained so far (knee wrap included):
- 495 of 790 muscle lines pass 5 mm or deeper inside bone somewhere in a joint's range: 74% of all muscle force.
- 122 of 153 muscles have such a line; 63 are already inside bone standing in the anatomical posture.
- Share of sweeps through bone: elbow and forearm 83%, knee 71%, wrist 63%, hip 59%, ankle and toes 59%, fingers 43%,
  shoulder 35%, spine and neck 33%. Sweeps with no fault of any kind: elbow 1%, hip 15%, fingers 19%, shoulder 27%.
- Examples: gluteus maximus 16 mm inside the femur and its hip-extension leverage reverses at deep flexion; middle
  deltoid 15-17 mm inside the humerus, abduction leverage -14..20 mm (real ~20-30 mm throughout); soleus and both
  gastrocnemius heads inside bone at rest; brachialis elbow leverage -11..11 mm.
- The "lifts off bone" test found almost nothing; it is weak (rest posture is its own reference) and proves little.

What this means: every strength figure, every teacher result and every trained policy so far sits on wrong leverage.
`check-human-muscles` (60 actions at one posture) could not see it. No training until the audit passes.

Fix direction (not yet built): routes solved per body from its own bones — a taut path round the bone signed-distance
field through each joint's range, reproduced at run time by wrap surfaces fitted to those bones (the knee mechanism,
many per line, CPU and GPU), so a wider or larger skeleton gets its own leverage. Gate: audit at 0 lines inside bone,
and leverage against published moment-arm measurements.


## 2026-12-19/20 — Muscle routes solved round the bones (owner: "Build the routes")

Replaces straight-chord lines of action (and the one-off knee wrap) for all 792 muscle lines. NO TRAINING until the
open faults below are closed; every existing policy is on the old leverage and must be retrained.

**Build order now:** `build-human-musculature.py` -> `build-human-body.py` -> `build-human-bone-occupancy.py` ->
`build-human-rest-routes.py` -> `build-human-pose-library.mjs` -> `build-human-routes.mjs` (3.5 min, 14 workers) ->
`build-human-muscle-reach.mjs`. The body builder rewrites body-male.json, so everything after it must be re-run.

**What was wrong, in order found (each measured on the bones):**
- Lines were straight chords: 495 of 790 through bone (74% of muscle force).
- Hinge joint centres sat in the gap between the bones, not in the rounded bone end: knee 23 mm too low (now the
  centre of the femoral condyles, r 26 mm), elbow 14 mm (trochlea/capitulum, r 16 mm), ankle per Inman's axis
  (I had typed +12 mm; wrong way). Hip and shoulder balls were already fitted.
- Centreline points are slice centroids, which fall inside the bone a muscle wraps (1126 points moved into the muscle's
  own flesh using its mesh); attachments were slice centroids too (1248 now at the far end of the muscle's contact
  patch on the bone). Gastrocnemius had extended the knee because of this.
- Half the quadriceps lines bypassed the kneecap. All now run to one kneecap, which is placed in each posture in the
  femur's groove plane, at its rest clearance, at the patellar ligament's length from the tuberosity.

**Method** (`scripts/human-route-solver.mjs`): taut string between attachments, kept out of bone (signed distance
grids, 3 mm, smoothed), held sideways to its bed (the rest course carried by the bones) by fascia (30 mm; 6 mm in hand
and foot sheaths: the one typed constant, not yet calibrated), free to slide along it, kept inside the rest skin
thickness. `build-human-routes.mjs` solves each line over a lattice of each joint it crosses, stepping outward from
the anatomical posture; lengths are stored and read as a quadratic B-spline (`humanRouteSpline`, CPU; `routeSpline`,
WGSL), length = rest length + sum over joints; leverage = slope. Neighbouring postures whose lengths differ by more
than the route's distance from the joint axis allows (a snap across a bone: 0.19% of pairs, 69 lines) are held to it.
Look at any route: `node scripts/render-human-route.mjs "<muscle>" <joint> <degs> out.svg`.

**Measured now** (`audit-human-muscle-paths.mjs`, `check-human-leverage.mjs`):
- Through bone 5 mm+: 26 of 792 lines (3% of force), all wrist and ankle tendons (was 495, 74%).
- Physics vs solved route: length median 0.2 mm, leverage median 0.9 mm (95th percentile 22 mm: the snapped lines).
- CPU/GPU <= 0.003 rad at 100 ticks. Teacher: spine 2.6, shoulder 9.7 (worse, was 7.7), elbow 3.2, wrist 3.1,
  hip 5.6 (was 4.8), knee 0.3, ankle 0.7 deg.
- Knee extension 274 N.m at 0, 302 at 60, 315 at 90, 210 at 120 deg (was 239 / 162 / 94 / 144).
- Leverage: quadriceps 26-35 mm (published ~40: this body's kneecap is 17 mm thick, 28 mm in front of the axis),
  soleus 36-51, tibialis anterior 27-47, gluteus maximus 58 falling to 5 at 120 deg, middle deltoid 20-25 from arm
  down to 40 deg, biceps 13-33, brachialis 12-33, triceps 12-20.

**Open faults (do not train on these yet):**
- Semitendinosus leverage 19 mm at 0 rising to 183 at 120 deg (published ~55): its mesh inserts 11 cm below the knee
  axis and nothing holds it at the pes anserinus. Semimembranosus and sartorius extend the straight knee by 7-15 mm.
- Knee flexion at 0 deg only 87 N.m; elbow flexion at 0 deg 22-26 N.m; shoulder extension 19 N.m; brachioradialis 88 mm
  at 120 deg (bowstrings); hip adduction 462 N.m (adductor magnus leverage ~100 mm).
- 69 lines snap somewhere (latissimus, pectoralis, deltoid at the shoulder's range corners, anconeus, supinator).
- Wrist and ankle tendons 5-8 mm into bone at range ends; fibularis longus wrong at the ankle.
- Muscle-action check 52 of 60 (was 56 on straight lines with different faults).
- Finger, toe and wrist joint centres not yet measured from the bone ends the way knee and elbow now are.
- Fascia length is uncalibrated; no table of published moment arms is checked automatically yet.
- Routes are length tables for this one body: another body (size, bone width) needs its own bake (3.5 min).


## 2026-12-20 — Routes, second pass: published-leverage pass mark, landmark attachments, free tendons

- `scripts/check-human-leverage-published.mjs`: 19 rows of measured leverage (Wretenberg 1996, Spoor 1992, Buford 1997,
  Herzog & Read 1993, Maganaris 1999/2000, Murray 1995-2002, Dostal 1986, Visser 1990, Ackland 2008). Pass = right way
  and within the measured range +-30%. **14 of 19.** None of these numbers builds the body; they only judge it.
- Attachments at bony landmarks measured on this body (in `build-human-body.py`): knee flexors where anatomy puts them
  (biceps femoris: head of fibula, 41 mm below the axis; semimembranosus: back of the medial tibial condyle, 42 mm;
  semitendinosus/gracilis/sartorius: pes anserinus, 61 mm) instead of mesh ends 7-14 cm down the shank; Achilles tendon
  at the rearmost calcaneus (48 mm behind, 26 below the ankle axis); rectus femoris at the anterior inferior iliac spine.
- Free tendon rule (solver): a span crossing from one bone to the next that lies 10 mm or more clear of all bone has no
  bed. Fixed the Achilles (its foot-carried bed dragged it forward as the foot pointed; leverage now rises into
  plantarflexion as measured). The 10 mm is a typed threshold.
- Removed: rest-skin limit (pushed the Achilles forward; did nothing for the hamstrings).
- Tried and REJECTED (each made routes erratic or put them back in bone): binding tendons that lie on bone tightly
  (twice: everywhere, and only at the attachment bone); all joint-crossing spans free; choosing the near edge of a
  contact patch for thin tendon ends (half of all ends counted as thin).

**Now:** through bone 32 of 794 lines (3% of force); snapped pairs 0.15% in 58 lines; actions 54 of 60; CPU/GPU
<= 0.001 rad. Knee extension 272 / 288 / 299 / 198 N.m at 0 / 60 / 90 / 120 deg; knee flexion 83 / 160 / 135; hip
extension 238 at 0, 533 at 60; plantarflexion 440. Teacher: spine 2.8, shoulder 11.1, elbow 6.7, wrist 1.8, hip 6.0,
knee 0.3, ankle 0.5 deg (arm worse than on straight lines: 7.7 and 4.0).

**Still failing the published check:** quadriceps 27 mm at 25 deg (40-50); biceps femoris at the knee 53 (21-30);
triceps 12 (20-26); rectus femoris at the hip 26 (38-48); middle deltoid with the arm down 23 (5-12).
**Other open faults:** arm routes (58 snapping lines are mostly shoulder and forearm; biceps jumps near 54 deg; elbow
flexion 25 N.m with the arm straight; shoulder extension 21-37 N.m); sartorius extends the straight knee; wrist and
ankle tendons 5-8 mm into bone at range ends; finger/toe/wrist joint centres unmeasured; fascia length uncalibrated.
Legs and trunk are in far better order than the arms.

- Triceps: the three heads end on the back edge of the olecranon's top (22 mm from the elbow axis, measured on the
  ulna). Leverage 19-21 mm with the arm straight (was 12), 11-17 through the bend; elbow extension 31-39 N.m.
  Published check unchanged at 14 of 19 (triceps still low at 60 deg: 12 against 20-26).


## 2026-12-20 — Routes, third pass: arms, rib cage, attachments (body now fit to retrain on)

- **What had broken the shoulder teacher:** (1) attachments. The "far end of the contact patch" rule put the deltoid's
  origin 35 mm inside the shoulder and several short muscles' two ends on top of each other; one (rectus capitis
  lateralis) then had its force scaled to -31 kN and wrenched the head 95 deg. Now: attachment = middle of the contact
  patch; a line shortened more than 30% by that keeps its old ends; the short-line force raise is capped fourfold.
  (2) latissimus dorsi's end had landed under the humeral head (23 mm from the joint) when the scan was carried from
  arms-down to the rest posture: landmark at the groove, 57 mm down the humerus. Extension leverage 45-50 mm when the
  arm is raised (Ackland: 46-54).
- Landmarks added, all measured on this body's bones: gastrocnemius heads (back of the femur 27-28 mm above the knee
  axis), biceps (radial tuberosity, 47 mm below the elbow axis; the short head had ended on the humerus and never
  crossed the elbow), triceps (olecranon), latissimus (groove).
- Rib cage: for muscles of the shoulder girdle and arm the ribs of each segment, with their vertebrae and sternum, are a
  closed solid (convex hull) so the string cannot slip between ribs.
- Tried and REJECTED: carrying leverage on in a straight line into impossible postures (it gave the quadriceps 178 mm
  at the knee and broke the teacher everywhere).
- Finger, toe and wrist joint centres were already measured from the bones (knuckles at the heads of the bones, wrist
  between lunate and capitate); my earlier note that they were not was wrong.

**Now:** published leverage 15 of 19; muscle actions 58 of 60; through bone 35 of 795 lines (4% of force, wrist and
ankle tendons at range ends); snapped pairs 0.21% in 86 lines (held to the physical limit); CPU/GPU <= 0.001 rad.
Teacher: spine 2.7, shoulder 5.8 (straight lines: 7.7), elbow 5.1, wrist 1.4, hip 6.0, knee 0.3, ankle 0.3 deg.
Knee extension 267/289/307/195 N.m at 0/60/90/120; knee flexion 122/178/138; hip extension 226 at 0, 576 at 60; elbow
flexion 40/88/74 at 0/60/90, extension 37-54; shoulder abduction 46-88, flexion 103-121, extension 39-86.

**Still outside the published range (geometry of this body or its landmarks, not solver faults as far as I can tell):**
quadriceps 27-31 mm (40-50): the patellar ligament runs 30 mm in front of the fitted axis; biceps femoris at the knee 45
(21-30): the fibular head is 48 mm from the axis; rectus femoris at the hip 26 (38-48); triceps at 60 deg 11 (20-26;
19-21 with the arm straight) which may be a route fault. Sartorius still extends the straight knee by 10 mm.

- **Build the body with `sh scripts/build-human-all.sh` only.** Running `build-human-body.py` alone rewrites
  body-male.json without rest routes, routes or reach; commit 36fa4dfb carried such a file (fixed in 35b41ccc), and the
  GPU teacher and gym checks run against it were meaningless. On the rebuilt body CPU and GPU teachers agree
  (shoulder 5.8, elbow 5.2, hip 6.0, knee 0.3 deg).
- Old policies do not survive the corrected body (crawl 0.24 m in 6 s; stand-up from a crouch holds 2.3 s), as expected.
- **Retraining started 2026-12-20:** crawl, same rewards as the approved round, from the old crawl policy, level reset
  to 0.3, lr from 2e-5 (the first update at 2e-4 moved the policy by kl 33). Log: scratchpad human-c21.log. Then
  stand-up from crouch and squat with the approved rewards. Old-body policies are backed up in the scratchpad
  (ckpt-crawl-oldbody-7102.json, human-motor-crawl-weights.oldbody.js).
- Open: fingers differ between CPU and GPU within one control tick under the teacher (about 0.1 rad), then come
  together; not yet explained. Straight-leg hip flexion stops near 46 deg (hamstrings); people reach 70-90.
