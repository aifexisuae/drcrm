/** True only when the database says a column does not exist (a migration has not been run yet). Any other error is a real problem and must not be hidden by a retry. */
export function isMissingColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === '42703' || err.code === 'PGRST204' || /column .* does not exist|could not find the .* column/i.test(err.message ?? '')
}
