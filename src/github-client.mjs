import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export class GitHubApiError extends Error {
  constructor(message, { errorType = 'api_error', status = null, endpoint = '' } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.errorType = errorType;
    this.status = status;
    this.endpoint = endpoint;
  }
}

export function parseHttpResponse(rawOutput, endpoint = '') {
  const text = typeof rawOutput === 'string' ? rawOutput : String(rawOutput ?? '');
  let status = 200;
  const headers = {};
  let body = text;

  if (/^HTTP\/\d(?:\.\d)?\s+\d{3}/i.test(text)) {
    const sepMatch = text.match(/\r?\n\r?\n/);
    if (sepMatch) {
      const headerBlock = text.slice(0, sepMatch.index);
      body = text.slice(sepMatch.index + sepMatch[0].length);
      const lines = headerBlock.split(/\r?\n/);
      const statusMatch = lines[0]?.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/i);
      if (statusMatch) status = Number(statusMatch[1]);
      for (let i = 1; i < lines.length; i++) {
        const idx = lines[i].indexOf(':');
        if (idx > 0) {
          const key = lines[i].slice(0, idx).trim().toLowerCase();
          const val = lines[i].slice(idx + 1).trim();
          headers[key] = headers[key] ? `${headers[key]}, ${val}` : val;
        }
      }
    }
  }

  let data;
  try {
    data = JSON.parse(body);
  } catch (err) {
    throw new GitHubApiError(`Invalid JSON response from GitHub API (${endpoint}): ${err.message}`, {
      errorType: 'invalid_json',
      status,
      endpoint,
    });
  }

  return { data, headers, status };
}

export function classifyGhError(err, endpoint = '') {
  if (err instanceof GitHubApiError) return err;

  const stderr = String(err?.stderr || '');
  const message = stderr.trim() || String(err?.message || 'Unknown GitHub API error');
  const httpMatch = message.match(/\bHTTP\s+(\d{3})\b/i);
  const status = typeof err?.status === 'number' ? err.status : httpMatch ? Number(httpMatch[1]) : null;

  if (err?.killed || err?.code === 'ETIMEDOUT' || err?.code === 'ERR_CHILD_PROCESS_TIMEOUT' || /timed?\s*out/i.test(message)) {
    return new GitHubApiError(message, { errorType: 'timeout', status, endpoint });
  }
  if (err?.errorType) {
    return new GitHubApiError(message, { errorType: err.errorType, status, endpoint });
  }
  if (status === 429 || (status === 403 && /rate.?limit|abuse|secondary/i.test(message))) {
    return new GitHubApiError(message, { errorType: 'rate_limit', status, endpoint });
  }
  if (status === 403) {
    return new GitHubApiError(message, { errorType: 'rate_limit', status: 403, endpoint });
  }
  if (status !== null && status >= 500 && status <= 599) {
    return new GitHubApiError(message, { errorType: 'server_error', status, endpoint });
  }
  if (status !== null && status >= 400) {
    return new GitHubApiError(message, { errorType: 'http_error', status, endpoint });
  }
  return new GitHubApiError(message, { errorType: 'api_error', status, endpoint });
}

export function parseLinkHeader(linkHeader) {
  if (!linkHeader || typeof linkHeader !== 'string') return {};
  const links = {};
  for (const part of linkHeader.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel=["']([^"']+)["']/i);
    if (m) links[m[2].toLowerCase()] = m[1];
  }
  return links;
}

function normalizeEndpoint(urlOrEndpoint) {
  if (urlOrEndpoint.startsWith('https://api.github.com/')) {
    return urlOrEndpoint.slice('https://api.github.com/'.length);
  }
  return urlOrEndpoint;
}

export async function fetchPaginatedPulls(client, repo, prLimit) {
  const perPage = Math.min(100, Math.max(1, prLimit));
  let endpoint = `repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${perPage}&page=1`;
  let page = 1;
  let pagesFetched = 0;
  const seen = new Set();
  const pulls = [];
  const errors = [];
  let shortfallReason = null;

  while (pulls.length < prLimit && endpoint) {
    let res;
    try {
      res = await client.requestJson(endpoint);
    } catch (err) {
      const classified = classifyGhError(err, err?.endpoint || endpoint);
      if (pagesFetched === 0) throw classified;
      errors.push({
        pr_number: null,
        endpoint: classified.endpoint || endpoint,
        error_type: classified.errorType,
        status: classified.status,
        message: classified.message,
      });
      shortfallReason = 'api_error';
      break;
    }

    const items = res?.data;
    if (!Array.isArray(items)) {
      const err = new GitHubApiError(`Expected array payload for PR list (${endpoint})`, {
        errorType: 'invalid_json',
        status: res?.status ?? 200,
        endpoint,
      });
      if (pagesFetched === 0) throw err;
      errors.push({
        pr_number: null,
        endpoint,
        error_type: err.errorType,
        status: err.status,
        message: err.message,
      });
      shortfallReason = 'api_error';
      break;
    }

    pagesFetched += 1;
    for (const pr of items) {
      if (pr && !seen.has(pr.number)) {
        seen.add(pr.number);
        pulls.push(pr);
        if (pulls.length >= prLimit) break;
      }
    }

    if (pulls.length >= prLimit || items.length === 0) break;

    const linkHeader = res?.headers?.link || res?.headers?.Link || '';
    const links = parseLinkHeader(linkHeader);
    if (links.next) {
      endpoint = normalizeEndpoint(links.next);
      page += 1;
    } else if (linkHeader) {
      break;
    } else if (items.length < perPage) {
      break;
    } else {
      page += 1;
      endpoint = `repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${perPage}&page=${page}`;
    }
  }

  if (pulls.length < prLimit && !shortfallReason) {
    shortfallReason = 'repo_exhausted';
  }

  return {
    pulls,
    pagesFetched,
    requested: prLimit,
    fewerThanRequested: pulls.length < prLimit,
    shortfallReason,
    errors,
  };
}

export function createGhClient({
  execFileFn = execFileAsync,
  maxBuffer = 20 * 1024 * 1024,
  timeoutMs = 30000,
} = {}) {
  return {
    async requestJson(endpoint) {
      let result;
      try {
        result = await execFileFn('gh', ['api', '--include', endpoint], {
          maxBuffer,
          timeout: timeoutMs,
        });
      } catch (err) {
        throw classifyGhError(err, endpoint);
      }
      return parseHttpResponse(result?.stdout ?? '', endpoint);
    },
  };
}
