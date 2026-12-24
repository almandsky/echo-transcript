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

const request = (method, path, { token, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({
    port: server.address().port,
    method,
    path,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, text }));
  });
  req.on('error', reject);
  req.end(body ? JSON.stringify(body) : undefined);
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

describe('/healthz', () => {
  it('answers with JSON that names the running commit', async () => {
    const { text } = await request('GET', '/healthz');
    expect(JSON.parse(text)).toEqual({ status: expect.any(String), revision: null });
  });
});
