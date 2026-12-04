import assert from "node:assert/strict";
import test from "node:test";
import { calculateMobileNeighborhoodQuality, settleMobileCellSitePower } from "../src/mobile-network-simulation.js";

test("cell site battery drains during a power outage and stops when exhausted",()=>{
  const state=settleMobileCellSitePower({active:true,electricityAvailable:false,
    capacityMbps:50,subscriberCapacity:200,powerConsumptionKw:2,
    batteryCapacityKwh:10,batteryRemainingKwh:1,batteryChargeKw:1,elapsedHours:1});
  assert.equal(state.active,false);
  assert.equal(state.poweredBy,"none");
  assert.equal(state.batteryRemainingKwh,0);
  assert.equal(state.status,"offline");
});

test("cell site uses grid and recharges its battery when electricity returns",()=>{
  const state=settleMobileCellSitePower({active:true,electricityAvailable:true,
    capacityMbps:50,subscriberCapacity:200,powerConsumptionKw:2,
    batteryCapacityKwh:10,batteryRemainingKwh:4,batteryChargeKw:2,elapsedHours:2});
  assert.equal(state.active,true);
  assert.equal(state.poweredBy,"grid");
  assert.equal(state.batteryRemainingKwh,8);
  assert.equal(state.status,"online");
});

test("overlapping powered sites improve neighborhood coverage and capacity",()=>{
  const result=calculateMobileNeighborhoodQuality({provincialDownloadMbps:2,
    provincialUploadMbps:1,provincialLatencyMs:350,provincialQualityScore:60,
    mobileNetworkAvailable:true,activeUsers:10,
    coverages:[{signalPercent:60,backgroundUsers:20,backgroundTrafficMbps:1},
      {signalPercent:50,backgroundUsers:20,backgroundTrafficMbps:1}],
    sites:[{active:true,capacityMbps:30,subscriberCapacity:100,signalPercent:60},
      {active:true,capacityMbps:20,subscriberCapacity:80,signalPercent:50}]});
  assert.equal(result.coveragePercent,80);
  assert.equal(result.activeSites,2);
  assert.equal(result.connectedUsers,30);
  assert.ok(result.effectiveDownloadMbps > 0);
});

test("no powered site means no neighborhood service even when provincial data exists",()=>{
  const result=calculateMobileNeighborhoodQuality({provincialDownloadMbps:3,
    provincialUploadMbps:1,provincialLatencyMs:300,provincialQualityScore:70,
    mobileNetworkAvailable:true,activeUsers:5,
    coverages:[{signalPercent:90,backgroundUsers:10,backgroundTrafficMbps:2}],
    sites:[{active:false,capacityMbps:100,subscriberCapacity:500,signalPercent:90}]});
  assert.equal(result.coveragePercent,0);
  assert.equal(result.status,"Sin cobertura");
  assert.equal(result.effectiveDownloadMbps,0);
});

test("network-wide outage overrides cell-site coverage",()=>{
  const result=calculateMobileNeighborhoodQuality({provincialDownloadMbps:3,
    provincialUploadMbps:1,provincialLatencyMs:300,provincialQualityScore:70,
    mobileNetworkAvailable:false,activeUsers:0,
    coverages:[{signalPercent:100,backgroundUsers:0,backgroundTrafficMbps:0}],
    sites:[{active:true,capacityMbps:100,subscriberCapacity:500,signalPercent:100}]});
  assert.equal(result.status,"Sin cobertura");
  assert.equal(result.qualityFactor,0);
});
