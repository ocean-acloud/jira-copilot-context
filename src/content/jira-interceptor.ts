import {
  extractGraphqlOperationName,
  isRelevantJiraHttpUrl,
  isTicketContentImageUrl,
} from '../shared/context-formatter';

const INTERCEPTOR_FLAG = '__jiraCopilotInterceptorInstalled';
const MESSAGE_SOURCE = 'jira-copilot-interceptor';
const MAX_ENTRY_SERIALIZED_CHARS = 80_000;

interface InterceptorWindow extends Window {
  [INTERCEPTOR_FLAG]?: boolean;
}

function postCaptured(type: 'HTTP_CAPTURED' | 'MEDIA_URL_CAPTURED', payload: unknown): void {
  try {
    window.postMessage(
      {
        source: MESSAGE_SOURCE,
        type,
        payload,
      },
      window.location.origin
    );
  } catch {
    // Never disrupt Jira page execution
  }
}

function safeResolveUrl(input: string | URL): string {
  try {
    return new URL(String(input), window.location.href).href;
  } catch {
    return String(input);
  }
}

function safeCompactBody(rawText: string): { body: unknown; truncated: boolean } {
  if (rawText.length > MAX_ENTRY_SERIALIZED_CHARS) {
    return {
      body: {
        _truncated: true,
        _originalLength: rawText.length,
        preview: rawText.slice(0, MAX_ENTRY_SERIALIZED_CHARS),
      },
      truncated: true,
    };
  }
  try {
    return { body: JSON.parse(rawText), truncated: false };
  } catch {
    return { body: rawText, truncated: false };
  }
}

function recordMediaIfRelevant(url: string): void {
  if (isTicketContentImageUrl(url)) {
    postCaptured('MEDIA_URL_CAPTURED', { url, timestamp: Date.now() });
  }
}

function install(): void {
  const win = window as InterceptorWindow;
  if (win[INTERCEPTOR_FLAG]) return;
  win[INTERCEPTOR_FLAG] = true;

  // --- Patch window.fetch ---
  const origFetch = window.fetch.bind(window);
  window.fetch = async function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    let url = '';
    let method = 'GET';
    let requestBody: unknown;

    try {
      if (typeof input === 'string' || input instanceof URL) {
        url = safeResolveUrl(input);
      } else if (input instanceof Request) {
        url = safeResolveUrl(input.url);
        method = input.method || 'GET';
      }
      if (init?.method) method = init.method.toUpperCase();
      else method = method.toUpperCase();
      if (typeof init?.body === 'string') {
        requestBody = init.body;
      }
      recordMediaIfRelevant(url);
    } catch {
      // ignore metadata extraction errors
    }

    const response = await origFetch(input, init);

    try {
      const contentType = response.headers.get('content-type') || '';
      const opName = extractGraphqlOperationName(url, requestBody);
      if (contentType.includes('json') && isRelevantJiraHttpUrl(url, opName)) {
        const clone = response.clone();
        clone
          .text()
          .then((text) => {
            if (!text) return;
            const { body, truncated } = safeCompactBody(text);
            postCaptured('HTTP_CAPTURED', {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              url,
              method,
              status: response.status,
              timestamp: Date.now(),
              operationName: opName,
              contentType,
              body,
              truncated,
            });
          })
          .catch(() => {
            // ignore clone read failure
          });
      }
    } catch {
      // never interfere with Jira
    }

    return response;
  };

  // --- Patch XMLHttpRequest ---
  interface MetaXhr extends XMLHttpRequest {
    __jcUrl?: string;
    __jcMethod?: string;
  }

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function patchedOpen(
    this: MetaXhr,
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ): void {
    try {
      this.__jcMethod = String(method || 'GET').toUpperCase();
      this.__jcUrl = safeResolveUrl(url);
      recordMediaIfRelevant(this.__jcUrl);
    } catch {
      // ignore
    }
    return origOpen.call(
      this,
      method,
      url,
      async !== undefined ? async : true,
      username ?? null,
      password ?? null
    );
  };

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function patchedSend(
    this: MetaXhr,
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const reqBody = typeof body === 'string' ? body : undefined;
    try {
      this.addEventListener('load', () => {
        try {
          const url = this.__jcUrl || '';
          const method = this.__jcMethod || 'GET';
          const contentType = this.getResponseHeader('content-type') || '';
          const opName = extractGraphqlOperationName(url, reqBody);
          if (
            contentType.includes('json') &&
            isRelevantJiraHttpUrl(url, opName) &&
            (this.responseType === '' || this.responseType === 'text')
          ) {
            const text = this.responseText;
            if (!text) return;
            const { body: parsed, truncated } = safeCompactBody(text);
            postCaptured('HTTP_CAPTURED', {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              url,
              method,
              status: this.status,
              timestamp: Date.now(),
              operationName: opName,
              contentType,
              body: parsed,
              truncated,
            });
          }
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }
    return origSend.call(this, body ?? null);
  };
}

install();
