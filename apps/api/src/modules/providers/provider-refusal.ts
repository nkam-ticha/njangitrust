// A provider's certain "no", raised before it started anything (rule 8): an operation refused with
// this error is failed or returned at once, because nothing was taken or sent. Anything else a
// provider throws is an unknown outcome and is never repeated blindly (see providerRefused).
export class ProviderRefusal extends Error {
  override name = 'ProviderRefusal';
  readonly refused = true;

  constructor(readonly reason: string) {
    super(reason);
  }
}
