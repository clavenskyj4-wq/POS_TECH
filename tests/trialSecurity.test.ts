// Pure unit tests for POS_TECH trial security logic (normalization, countdown math, progress clamping, threshold deduplication).
// Run with: npx tsx tests/trialSecurity.test.ts
import assert from 'node:assert/strict';
import {
  computeTrialFingerprints,
  issueTrialOtp,
  normalizeEmailForTrial,
  normalizePhoneForTrial,
  normalizeTaxIdForTrial,
  verifyTrialOtp,
} from '../src/server/trialSecurityServer.ts';
import {
  computeTrialConsumedPercent,
  decomposeSeconds,
  evaluateTrialStatus,
} from '../src/utils/trialSecurity.ts';
import { resolveActiveTrialThreshold } from '../src/services/trialSecurityService.ts';
import type { Subscription, Tenant } from '../src/types/database.ts';

// 1. Normalization (Gmail dots, +alias, phone E.164, tax ID)
assert.equal(normalizeEmailForTrial('Jean.Dupont+test@gmail.com'), 'jeandupont@gmail.com');
assert.equal(normalizeEmailForTrial('  ADMIN@GoogleMail.COM '), 'admin@gmail.com');
assert.equal(normalizePhoneForTrial('00509 37 00-1234'), '+50937001234');
assert.equal(normalizeTaxIdForTrial(' 001-234 567/8 '), '0012345678');

// 2. Deterministic HMAC-SHA256 fingerprinting matches aliases
const fpA = computeTrialFingerprints({
  email: 'J.Smith+1@gmail.com',
  phone: '+509 3711-2233',
  taxId: '001-999-888',
  name: 'Boutique Étoile',
  city: 'Port-au-Prince',
  ip: '190.10.20.30',
});
const fpB = computeTrialFingerprints({
  email: 'jsmith@gmail.com',
  phone: '0050937112233',
  taxId: '001999888',
  name: 'boutique   etoile',
  city: 'port-au-prince',
  ip: '190.10.20.40',
});
assert.equal(fpA.emailHash, fpB.emailHash);
assert.equal(fpA.phoneHash, fpB.phoneHash);
assert.equal(fpA.taxIdHash, fpB.taxIdHash);
assert.equal(fpA.nameCityHash, fpB.nameCityHash);
assert.notEqual(fpA.ipHash, fpB.ipHash);

// 3. OTP issuance, wrong-code rejection, valid verification
const otp = issueTrialOtp('+509 3712-3456');
assert.equal(otp.ok, true);
assert.ok(otp.code && /^\d{6}$/.test(otp.code));
const badCheck = verifyTrialOtp('+509 3712-3456', otp.code === '000000' ? '111111' : '000000');
assert.equal(badCheck.ok, false);
const goodCheck = verifyTrialOtp('+509 3712-3456', otp.code!);
assert.equal(goodCheck.ok, true);
assert.equal(goodCheck.verified, true);

// 4. Countdown decomposition & clamped progress percentage
assert.deepEqual(decomposeSeconds(14 * 86400 + 8 * 3600 + 35 * 60 + 42), {
  days: 14,
  hours: 8,
  minutes: 35,
  seconds: 42,
});
assert.equal(computeTrialConsumedPercent(604800, 604800), 0);
assert.equal(computeTrialConsumedPercent(604800, 0), 100);
assert.equal(computeTrialConsumedPercent(604800, 302400), 50);
assert.equal(computeTrialConsumedPercent(604800, 999999), 0);

// 5. Alert thresholds
assert.equal(resolveActiveTrialThreshold(7 * 86400, false), '7d');
assert.equal(resolveActiveTrialThreshold(3 * 86400, false), '3d');
assert.equal(resolveActiveTrialThreshold(24 * 3600, false), '24h');
assert.equal(resolveActiveTrialThreshold(6 * 3600, false), '6h');
assert.equal(resolveActiveTrialThreshold(3600, false), '1h');
assert.equal(resolveActiveTrialThreshold(0, true), 'expired');

// 6. Status evaluation: active trial, expired trial, converted to paid
const now = Date.now();
const baseTenant: Tenant = {
  id: 't-1',
  name: 'Demo',
  slug: 'demo',
  business_type: 'Boutique',
  email: 'a@example.com',
  phone: '+50937000000',
  address: '',
  city: 'Port-au-Prince',
  country: 'HT',
  status: 'trial',
  license_key: 'K1',
  requested_plan: 'trial' as Tenant['requested_plan'],
  created_at: new Date(now - 2 * 86400_000).toISOString(),
  updated_at: new Date(now).toISOString(),
};
const activeSub: Subscription = {
  id: 's-1',
  tenant_id: 't-1',
  plan: 'starter',
  status: 'trialing',
  monthly_price: 0,
  max_users: 5,
  max_products: 2000,
  starts_at: new Date(now - 2 * 86400_000).toISOString(),
  trial_ends_at: new Date(now + 5 * 86400_000).toISOString(),
  initial_trial_seconds: 7 * 86400,
  expires_at: new Date(now + 5 * 86400_000).toISOString(),
  created_at: new Date(now - 2 * 86400_000).toISOString(),
  updated_at: new Date(now).toISOString(),
};
const activeEval = evaluateTrialStatus(baseTenant, activeSub, false, 0, 7);
assert.equal(activeEval.isTrial, true);
assert.equal(activeEval.isExpired, false);
assert.ok(activeEval.consumedPercent > 27 && activeEval.consumedPercent < 30);

const paidEval = evaluateTrialStatus(
  { ...baseTenant, status: 'active' },
  { ...activeSub, status: 'converted_to_paid', trial_ends_at: undefined },
  false,
  0,
  7
);
assert.equal(paidEval.isTrial, false);
assert.equal(paidEval.isConvertedToPaid, true);

console.log('ALL TRIAL SECURITY TESTS PASSED (6/6 groups)');
