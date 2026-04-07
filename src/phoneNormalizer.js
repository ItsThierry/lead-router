/**
 * phoneNormalizer.js — Normalize phone numbers for reliable dedup
 *
 * Problem: "555-123-4567", "+1 (555) 123-4567", and "5551234567"
 * are all the same number. Close CRM won't match them if formats differ.
 * We normalize before querying and before writing.
 *
 * Strategy:
 *   1. Strip all non-digit characters
 *   2. Handle US country code (leading 1 + 10 digits = strip the 1)
 *   3. Return null if not a valid phone number (skip phone dedup)
 */

/**
 * Normalize a phone number to digits only (US format: 10 digits).
 *
 * @param {string|null|undefined} phone
 * @returns {string|null} 10-digit string or null if invalid
 */
function normalizePhone(phone) {
  if (!phone) return null;

  // Strip everything except digits
  const digits = phone.replace(/\D/g, '');

  if (digits.length === 10) {
    return digits;
  }

  // Handle US country code: +1 prefix
  if (digits.length === 11 && digits.startsWith('1')) {
    return digits.slice(1);
  }

  // International numbers or invalid — return as-is stripped
  // (still better than comparing formatted strings)
  if (digits.length >= 7) {
    return digits;
  }

  return null;
}

/**
 * Format a normalized phone for Close CRM API queries.
 * Close accepts digits-only in search queries.
 *
 * @param {string} normalizedPhone
 * @returns {string}
 */
function formatForClose(normalizedPhone) {
  return normalizedPhone;
}

module.exports = { normalizePhone, formatForClose };
