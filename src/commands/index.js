const link = require('./link');
const unlink = require('./unlink');
const status = require('./status');
const recent = require('./recent');
const rotation = require('./rotation');
const hours = require('./hours');
const recvc = require('./recvc');
const mvc = require('./mvc');
const topmsg = require('./topmsg');
const profile = require('./profile');

const commandList = [link, unlink, status, recent, rotation, hours, recvc, mvc, topmsg, profile];
const commandMap = new Map(commandList.map((cmd) => [cmd.data.name, cmd]));

module.exports = {
  commandList,
  commandMap,
};
