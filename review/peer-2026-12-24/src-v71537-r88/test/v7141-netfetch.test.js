'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { isNetworkError } = require('../src/net-fetch');

assert(isNetworkError(Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })));
assert(isNetworkError(new Error('net::ERR_PROXY_CONNECTION_FAILED')));
assert(!isNetworkError(new Error('The operation was aborted')));
assert(!isNetworkError(new Error('HTTP 401')));

const mxb = fs.readFileSync(path.join(__dirname, '../src/manxiaobai.js'), 'utf8');
assert(mxb.includes("require('./net-fetch')"), 'manxiaobai uses proxy-aware fetch');
assert((mxb.match(/fetchImpl \|\| proxyAwareFetch/g) || []).length >= 2, 'api+download proxy-aware');
const ab = fs.readFileSync(path.join(__dirname, '../src/account-balance.js'), 'utf8');
assert(ab.includes('proxyAwareFetch'), 'balance proxy-aware');
console.log('v7141 netfetch ok');
