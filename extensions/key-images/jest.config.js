const base = require('../../jest.config.base.js');
const pkg = require('./package');

module.exports = {
  ...base,
  displayName: pkg.name,
  moduleNameMapper: {
    ...base.moduleNameMapper,
    '^@ohif/core$': '<rootDir>/../../platform/core/src',
    '@ohif/(.*)': '<rootDir>/../../platform/$1/src',
  },
};
