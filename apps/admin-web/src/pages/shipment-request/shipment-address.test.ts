import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { intakeHash, migrateShipmentHash, shipmentHash, shipmentTaskHash } from './shipment-address';

test('并进运单页的旧地址各落在自己那一队，检索词带着走；别的地址不动', () => {
  equal(migrateShipmentHash('#/acceptance-review'), '#/shipment-request-inquiry?task=review');
  equal(migrateShipmentHash('#/authorized-disposition'), '#/shipment-request-inquiry?task=restricted');
  equal(migrateShipmentHash('#/control-release-refusals?q=SYN%201'), '#/shipment-request-inquiry?task=release&q=SYN+1');
  equal(migrateShipmentHash('#/post-intake-disposition'), '#/shipment-request-inquiry?task=stop');
  equal(migrateShipmentHash('#/cancel-parcel'), '#/shipment-request-inquiry');
  equal(migrateShipmentHash('#/stalled-work'), '#/shipment-request-inquiry');
  equal(migrateShipmentHash('#/stalled-work?tab=goods&q=C1'), '#/shipment-request-inquiry?task=goods&q=C1');
  equal(migrateShipmentHash('#/fba-shipment'), '#/shipment-request?to=warehouse');
  for (const hash of ['#/shipment-request', '#/shipment-request-inquiry/P1', '#/acceptance-review-x', '#/workbench', '']) equal(migrateShipmentHash(hash), hash);
});

test('一队、一票各有自己的地址', () => {
  equal(shipmentTaskHash('items'), '#/shipment-request-inquiry?task=items');
  equal(shipmentTaskHash(), '#/shipment-request-inquiry');
  equal(shipmentHash('SHR 1'), '#/shipment-request-inquiry/SHR%201');
  equal(intakeHash(), '#/shipment-request');
  equal(intakeHash({ like: 'SHR-1' }), '#/shipment-request?like=SHR-1');
});
