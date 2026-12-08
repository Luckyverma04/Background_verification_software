"use strict";
const dns = require("node:dns").promises;
const http = require("node:http");
const https = require("node:https");
const axios = require("axios");
const ipaddr = require("ipaddr.js");

function isPublic(address) {
  try {
    let ip = ipaddr.parse(address);
    if (ip.kind() === "ipv6" && ip.isIPv4MappedAddress()) ip = ip.toIPv4Address();
    return ip.range() === "unicast";
  } catch { return false; }
}

async function safeRequest(value, options = {}) {
  let url = new URL(value);
  const deadline = Date.now() + (options.timeout || 10000);
  for (let hop = 0; hop <= 3; hop++) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Unsupported remote URL");
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = await dns.lookup(hostname, { all: true });
    if (!addresses.length || addresses.some(item => !isPublic(item.address))) throw new Error("Remote address is not public");
    // Pin the vetted address for this connection to prevent DNS rebinding.
    const lookup = (_host, config, callback) => {
      const first = addresses[0];
      if (config?.all) callback(null, [first]);
      else callback(null, first.address, first.family);
    };
    const agentOptions = { lookup };
    const httpAgent = new http.Agent(agentOptions);
    const httpsAgent = new https.Agent(agentOptions);
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Remote request timed out");
      const response = await axios.request({
        ...options, url: url.href, timeout: remaining, proxy: false, maxRedirects: 0,
        httpAgent, httpsAgent, maxContentLength: 5 * 1024 * 1024,
        validateStatus: status => status >= 200 && status < 400,
      });
      if (response.status < 300) return response;
      if (!response.headers.location || hop === 3) throw new Error("Invalid redirect chain");
      url = new URL(response.headers.location, url);
    } finally { httpAgent.destroy(); httpsAgent.destroy(); }
  }
}
module.exports = { safeRequest, isPublic };
