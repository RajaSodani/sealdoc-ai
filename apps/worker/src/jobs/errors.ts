/**
 * A failure that another attempt cannot fix (a damaged or password-protected file, an
 * unsupported layout). The job fails at once instead of retrying. `code` is shown to the
 * user, so it names the problem without quoting any content.
 */
export class PermanentJobError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'PermanentJobError';
  }
}
