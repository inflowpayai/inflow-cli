export interface OdpCommandErrorDetail {
  code: string;
  details?: { reason: string; status?: number };
  exitCode?: number;
  message: string;
  retryable?: boolean;
}

export interface OdpCommandContext {
  error(detail: OdpCommandErrorDetail): never;
}

export class OdpCommandError extends Error {
  constructor(readonly detail: OdpCommandErrorDetail) {
    super(detail.message);
  }
}

export function odpCommandError(detail: OdpCommandErrorDetail): never {
  throw new OdpCommandError(detail);
}

export async function executeOdpCommand<Result>(
  context: OdpCommandContext,
  operation: () => Promise<Result> | Result,
  present: (result: Result) => Promise<void>,
  fallback: OdpCommandErrorDetail,
): Promise<Result> {
  try {
    const result = await operation();
    await present(result);
    return result;
  } catch (error) {
    return context.error(error instanceof OdpCommandError ? error.detail : fallback);
  }
}

export function httpReadFailure(code: string, status: number, source: 'Service' | 'directory'): never {
  const retryable = status === 429 || status >= 500;
  const [reason, guidance] = httpGuidance(status);
  return odpCommandError({
    code,
    details: { reason, status },
    message: `The ${source} returned HTTP ${status}. ${guidance}`,
    retryable,
  });
}

function httpGuidance(status: number): [string, string] {
  switch (status) {
    case 400:
    case 422:
      return ['request_rejected', 'Check the requested parameters before trying again.'];
    case 401:
    case 403:
      return ['access_denied', 'Check authentication and access to this resource.'];
    case 404:
      return ['not_found', 'Check the resource identifier and origin.'];
    case 429:
      return ['rate_limited', 'Rate limit reached. Retry later.'];
    default:
      return status >= 500
        ? ['service_unavailable', 'Service unavailable. Retry later.']
        : ['http_error', 'Check the request and resource availability.'];
  }
}

export function oversizedReadFailure(code: string, source: 'Service' | 'directory'): never {
  return odpCommandError({
    code,
    details: { reason: 'response_too_large' },
    message: `The ${source} response exceeds the size limit. Ask the provider for a smaller response.`,
    retryable: false,
  });
}
