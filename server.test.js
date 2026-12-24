/**
 * @jest-environment node
 */
const crypto = require('crypto');
const http = require('http');

const mockKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

// Set before server.js loads, so a real .env doesn't replace them.
process.env.AUTH0_DOMAIN = 'login.test';
process.env.AUTH0_AUDIENCE = 'https://api.test';

// No test may call an outside service.
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('jwks-rsa', () => ({
  expressJwtSecret: () => async () => mockKeys.publicKey.export({ type: 'spki', format: 'pem' })
}));
jest.mock('@opendocsg/pdf2md', () => jest.fn(async () => '# Title'));
jest.mock('./src/server/utils/SalesforceClient', () => ({
  getSalesforceAuthToken: jest.fn(async () => 'salesforce-token'),
  queryData: jest.fn(async () => ({ records: [{ total: 1 }] }))
}));

const { queryData } = require('./src/server/utils/SalesforceClient');
const app = require('./server');

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

const tokenWith = (permissions) => {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: 'https://login.test/', aud: 'https://api.test', iat: now, exp: now + 60, permissions
  })}`;
  return `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), mockKeys.privateKey).toString('base64url')}`;
};

let server;

const request = (method, path, { token, body, raw, type = 'application/json' } = {}) => new Promise((resolve, reject) => {
  const req = http.request({
    port: server.address().port,
    method,
    path,
    headers: {
      'Content-Type': type,
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  req.end(raw || (body ? JSON.stringify(body) : undefined));
});

beforeAll((done) => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  server = app.listen(0, '127.0.0.1', done);
});
afterAll((done) => { server.close(done); });
beforeEach(() => { queryData.mockClear(); });

describe('/query', () => {
  const body = { query: 'SELECT Id FROM Order__c' };

  it('refuses a request without a login', async () => {
    const { status } = await request('POST', '/query', { body });
    expect(status).toBe(401);
    expect(queryData).not.toHaveBeenCalled();
  });

  it('refuses a login without the AI Assistant permission', async () => {
    const { status } = await request('POST', '/query', { body, token: tokenWith(['read:completions']) });
    expect(status).toBe(403);
    expect(queryData).not.toHaveBeenCalled();
  });

  it('answers a login with the AI Assistant permission', async () => {
    const { status, text } = await request('POST', '/query', { body, token: tokenWith(['read:completions', 'read:workgpt']) });
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ records: [{ total: 1 }] });
    expect(queryData).toHaveBeenCalledWith({ query: body.query, accessToken: 'salesforce-token' });
  });
});

describe('/upload-pdf', () => {
  const pdf = (bytes) => ({
    type: 'multipart/form-data; boundary=edge',
    raw: Buffer.concat([
      Buffer.from('--edge\r\nContent-Disposition: form-data; name="pdfFile"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
      Buffer.alloc(bytes, 'x'),
      Buffer.from('\r\n--edge--\r\n')
    ])
  });

  it('refuses a file without a login', async () => {
    const { status } = await request('POST', '/upload-pdf', pdf(10));
    expect(status).toBe(401);
  });

  it('converts a file with a login', async () => {
    const { status, text } = await request('POST', '/upload-pdf', { ...pdf(10), token: tokenWith(['read:completions']) });
    expect(status).toBe(200);
    expect(text).toBe('# Title');
  });

  it('refuses an incomplete upload', async () => {
    const { raw, type } = pdf(10);
    const { status } = await request('POST', '/upload-pdf', { raw: raw.slice(0, -20), type, token: tokenWith(['read:completions']) });
    expect(status).toBe(400);
    expect((await request('GET', '/healthz')).text).toContain('"revision"');
  });

  it('refuses text fields', async () => {
    const raw = Buffer.from('--edge\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n--edge--\r\n');
    const { status } = await request('POST', '/upload-pdf', { ...pdf(10), raw, token: tokenWith(['read:completions']) });
    expect(status).toBe(400);
  });

  it('refuses a file over 10 MB', async () => {
    const { status } = await request('POST', '/upload-pdf', { ...pdf(10 * 1024 * 1024 + 1), token: tokenWith(['read:completions']) });
    expect(status).toBe(413);
  });
});

describe('/turndown', () => {
  const body = { text: '<h1>Title</h1>' };

  it('refuses a request without a login', async () => {
    const { status } = await request('POST', '/turndown', { body });
    expect(status).toBe(401);
  });

  it('converts text with a login', async () => {
    const { status } = await request('POST', '/turndown', { body, token: tokenWith(['read:completions']) });
    expect(status).toBe(200);
  });
});

describe('/healthz', () => {
  it('answers with JSON that names the running commit', async () => {
    const { text } = await request('GET', '/healthz');
    expect(JSON.parse(text)).toEqual({ status: expect.any(String), revision: null });
  });
});
