import { createCaravelMesh, indexCaravelMesh } from './caravel.js';
import {createVictoryMesh} from './victory.js';
import {createAdditionalShipMesh} from './additional-ships.js';
import {createRowingShipMesh} from './rowing-ships.js';
import {createLaterSailShipMesh} from './later-sail-ships.js';
import {createRigGPUData} from './rig-gpu-data.js';
import {ADDITIONAL_DESIGNS} from './models/additional.js';
import {ROWING_DESIGNS} from './models/rowing.js';
import {LATER_SAIL_DESIGNS} from './models/later-sail.js';
import { requirePlayableShipModel } from './ship-models.js';
import { deepFreeze } from './rig-definition.js';
import { createPartAssemblyCatalog } from './part-assembly.js';
import { prepareShipFracture } from './ship-fracture.js';
import { createShipCollider } from './ship-collider.js';
import { appendVesselStations, buildVesselDetail } from './vessel-detail.js';

// CPU geometry is immutable model data; transforms, crew poses, moisture and
// wake state remain per vessel. Consumers may share these buffers for uploads.
const sharedShipAssets = new Map();
export function createShipAssetCache() {
  const assets = new Map();
  return {
    get(modelId = 'nina') {
      const model = requirePlayableShipModel(modelId);
      if(model.gpuPose!==true)throw Error('Ship graphics require the shared WebGPU pose pipeline: '+model.id);
      const key = JSON.stringify([model.id, model.revision]);
      if (!assets.has(key)) {
        if (!sharedShipAssets.has(key)) {
          // Do not let a planned rig accidentally reuse Niña's mesh or animation.
          const builders={nina:createCaravelMesh,victory:createVictoryMesh};
          for(const id of Object.keys(ADDITIONAL_DESIGNS))builders[id]=options=>createAdditionalShipMesh(id,options);
          for(const id of Object.keys(ROWING_DESIGNS))builders[id]=options=>createRowingShipMesh(id,options);
          for(const id of Object.keys(LATER_SAIL_DESIGNS))builders[id]=options=>createLaterSailShipMesh(id,options);
          if (!builders[model.id]) throw new Error(`No mesh builder for ready ship model ${model.id}`);
          // Her stations' geometry (crow's nest, colours, working anchor) is part of her assembly like any other part.
          const groups = [], raw = appendVesselStations(model, builders[model.id]({ groups }), groups);
          const indexed = indexCaravelMesh(raw);
          const { vertices, indices, groups: fracturedGroups, fracture } = prepareShipFracture({ modelId: model.id, model, vertices: indexed.vertices, indices: indexed.indices, groups });
          const partAssembly = createPartAssemblyCatalog({
            domain: 'ship',
            modelId: model.id,
            vertices,
            vertexStride: 9,
            indices,
            groups: fracturedGroups,
          });
          // Her detail layer: what is thinner than a ball, held by the parts it rides (js/vessel-detail.js).
          const detail = buildVesselDetail({ model, vertices, indices, groups: fracturedGroups });
          // Her anchor's iron is struck where her detail pass lays it: hung by its eye at the cathead, or let go.
          const ironEye = detail.model[19] > 0 ? Array.from(detail.model.subarray(16, 19)) : null;
          const collider = createShipCollider({ model, vertices, indices, groups: fracturedGroups, fracture, ironEye });
          const shared={ model, vertices, indices, groups: deepFreeze(fracturedGroups), partAssembly, fracture, collider, detail, gpuPose:true };
          if(model.rig?.backend==='surfaces-v1'){
            shared.rigGPUData=createRigGPUData(shared);
          }
          sharedShipAssets.set(key, Object.freeze(shared));
        }
        assets.set(key, Object.freeze({ ...sharedShipAssets.get(key) }));
      }
      return assets.get(key);
    },
  };
}
