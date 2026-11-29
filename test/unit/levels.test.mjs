import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  LEVEL_THRESHOLDS,
  computeLevelFromExp,
  computeLevelInfo,
  computeCheckinExp,
  normalizeSpecialTitle,
  resolveUserTitles
} from '../../src/shared/levels.js';

describe('levels.js', () => {
  it('computes levels Lv1..Lv6 from EXP thresholds', () => {
    assert.equal(computeLevelFromExp(0), 1);
    assert.equal(computeLevelFromExp(49), 1);
    assert.equal(computeLevelFromExp(50), 2);
    assert.equal(computeLevelFromExp(150), 3);
    assert.equal(computeLevelFromExp(350), 4);
    assert.equal(computeLevelFromExp(700), 5);
    assert.equal(computeLevelFromExp(1200), 6);
    assert.equal(computeLevelFromExp(99999), 6);
    assert.equal(LEVEL_THRESHOLDS.length, 6);
  });

  it('computes progress info and respects minLevel', () => {
    const info1 = computeLevelInfo(25, 1);
    assert.equal(info1.level, 1);
    assert.equal(info1.levelTitle, 'Lv1');
    assert.equal(info1.nextLevelExp, 50);
    assert.equal(info1.progressPct, 50);
    assert.equal(info1.isMax, false);

    const infoMax = computeLevelInfo(1500, 6);
    assert.equal(infoMax.level, 6);
    assert.equal(infoMax.levelTitle, 'Lv6');
    assert.equal(infoMax.progressPct, 100);
    assert.equal(infoMax.isMax, true);
  });

  it('resolves coexisting levelTitle (Lv1~Lv6) and specialTitle (Admin, Ownner)', () => {
    const owner = resolveUserTitles({ level: 6, role: 'super_admin' });
    assert.equal(owner.levelTitle, 'Lv6');
    assert.equal(owner.specialTitle, 'Ownner');
    assert.deepEqual(owner.titles, ['Lv6', 'Ownner']);

    const admin = resolveUserTitles({ level: 4, role: 'admin' });
    assert.equal(admin.levelTitle, 'Lv4');
    assert.equal(admin.specialTitle, 'Admin');
    assert.deepEqual(admin.titles, ['Lv4', 'Admin']);

    const custom = resolveUserTitles({ level: 2, role: 'user', specialTitle: 'Admin' });
    assert.deepEqual(custom.titles, ['Lv2', 'Admin']);

    const normal = resolveUserTitles({ level: 1, role: 'user' });
    assert.equal(normal.specialTitle, null);
    assert.deepEqual(normal.titles, ['Lv1']);
  });

  it('normalizes special titles and computes check-in EXP with streak cap', () => {
    assert.equal(normalizeSpecialTitle('Admin'), 'Admin');
    assert.equal(normalizeSpecialTitle('Ownner'), 'Ownner');
    assert.equal(normalizeSpecialTitle('Owner'), 'Ownner');
    assert.equal(normalizeSpecialTitle('Banned'), null);
    assert.equal(normalizeSpecialTitle('Unknown'), null);

    assert.equal(computeCheckinExp(1), 15);
    assert.equal(computeCheckinExp(2), 17);
    assert.equal(computeCheckinExp(8), 29);
    assert.equal(computeCheckinExp(30), 29);
  });
});
