import assert from "node:assert/strict";
import test from "node:test";
import { allocateWaterAcrossNetwork, settleMainReservoirAfterSectorAllocation, type WaterAllocationSegment } from "../src/water-network-allocation.js";

const edge=(id:string,fromNode:string,toNode:string,capacityM3:number,conditionPercent=100,leakagePercent=0):WaterAllocationSegment =>
  ({id,fromNode,toNode,capacityM3,conditionPercent,leakagePercent,valveOpen:true,active:true});

test("shared trunk capacity and source supply are never duplicated across branches",()=>{
  const result=allocateWaterAcrossNetwork({sourceNode:"plant",sourceAvailableM3:100,
    segments:[edge("trunk","plant","junction",60),edge("a","junction","a",60),edge("b","junction","b",60)],
    demands:[{id:"A",node:"a",demandM3:50},{id:"B",node:"b",demandM3:50}]});
  assert.equal(result.sourceUsedM3,60);
  assert.equal(result.totalDeliveredM3,60);
  assert.equal(result.sourceRemainingM3,40);
  assert.equal(result.neighborhoods.reduce((n,x)=>n+x.deliveredM3,0),60);
});

test("losses consume upstream volume and are included in allocation",()=>{
  const result=allocateWaterAcrossNetwork({sourceNode:"s",sourceAvailableM3:45,
    segments:[edge("leaky","s","n",100,80,10)],
    demands:[{id:"N",node:"n",demandM3:50}]});
  assert.equal(result.totalDeliveredM3,32.4);
  assert.equal(result.totalLostM3,12.6);
  assert.equal(result.sourceUsedM3,45);
});

test("alternate routes are used when the shortest path is saturated",()=>{
  const result=allocateWaterAcrossNetwork({sourceNode:"s",sourceAvailableM3:100,
    segments:[edge("short","s","x",10),edge("short-end","x","n",10),edge("long-a","s","y",100),edge("long-b","y","n",100)],
    demands:[{id:"N",node:"n",demandM3:50}]});
  assert.equal(result.totalDeliveredM3,50);
  assert.deepEqual(result.neighborhoods[0].paths,[["short","short-end"],["long-a","long-b"]]);
});

test("closed or inactive segments cannot carry water",()=>{
  const result=allocateWaterAcrossNetwork({sourceNode:"s",sourceAvailableM3:100,
    segments:[{...edge("closed","s","n",100),valveOpen:false}],
    demands:[{id:"N",node:"n",demandM3:50}]});
  assert.equal(result.totalDeliveredM3,0);
});

test("demand beyond production is capped and priority is deterministic",()=>{
  const result=allocateWaterAcrossNetwork({sourceNode:"s",sourceAvailableM3:30,
    segments:[edge("a","s","a",100),edge("b","s","b",100)],
    demands:[{id:"low",node:"b",demandM3:30,priority:1},{id:"high",node:"a",demandM3:30,priority:5}]});
  assert.equal(result.neighborhoods.find(x=>x.neighborhoodId==="high")?.deliveredM3,30);
  assert.equal(result.neighborhoods.find(x=>x.neighborhoodId==="low")?.deliveredM3,0);
  assert.ok(result.totalDeliveredM3<=result.sourceAvailableM3);
});

test("overflow supplies sectors before drawing down the main reservoir",()=>{
  const result=settleMainReservoirAfterSectorAllocation({
    storedAfterMainDemandM3:20,grossRemainingAfterMainDemandM3:35,sectorSourceUsedM3:22
  });
  assert.equal(result.overflowM3,15);
  assert.equal(result.drawFromStorageM3,7);
  assert.equal(result.storedRemainingM3,13);
});

test("sector allocation cannot make the main reservoir negative",()=>{
  const result=settleMainReservoirAfterSectorAllocation({
    storedAfterMainDemandM3:20,grossRemainingAfterMainDemandM3:20,sectorSourceUsedM3:25
  });
  assert.equal(result.sourceUsedM3,20);
  assert.equal(result.drawFromStorageM3,20);
  assert.equal(result.storedRemainingM3,0);
});

test("unused production overflow does not falsely increase stored tank volume",()=>{
  const result=settleMainReservoirAfterSectorAllocation({
    storedAfterMainDemandM3:20,grossRemainingAfterMainDemandM3:35,sectorSourceUsedM3:5
  });
  assert.equal(result.drawFromStorageM3,0);
  assert.equal(result.storedRemainingM3,20);
});

test("repeating the same pure settlement inputs produces identical allocation",()=>{
  const input={sourceNode:"s",sourceAvailableM3:40,segments:[edge("e","s","n",40)],
    demands:[{id:"N",node:"n",demandM3:25}]};
  assert.deepEqual(allocateWaterAcrossNetwork(input),allocateWaterAcrossNetwork(input));
});

test("prefers a healthy alternate route over a damaged shorter route",()=>{
  const result=allocateWaterAcrossNetwork({sourceNode:"s",sourceAvailableM3:100,
    segments:[edge("short-damaged","s","n",100,20,50),edge("long-healthy-a","s","x",100),edge("long-healthy-b","x","n",100)],
    demands:[{id:"N",node:"n",demandM3:50}]});
  assert.equal(result.totalDeliveredM3,50);
  assert.deepEqual(result.neighborhoods[0].paths,[["long-healthy-a","long-healthy-b"]]);
});
