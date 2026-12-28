// ~~ ENV
const dotenv = require('dotenv');
//
const path = require('path');
const fs = require('fs');

const webpack = require('webpack');

// ~~ PLUGINS
// const BundleAnalyzerPlugin = require('webpack-bundle-analyzer').BundleAnalyzerPlugin;
const TerserJSPlugin = require('terser-webpack-plugin');

// ~~ PackageJSON
// const vtkRules = require('vtk.js/Utilities/config/dependency.js').webpack.core
//   .rules;
// ~~ RULES
// const loadShadersRule = require('./rules/loadShaders.js');
const loadWebWorkersRule = require('./rules/loadWebWorkers.js');
const transpileJavaScriptRule = require('./rules/transpileJavaScript.js');
const cssToJavaScript = require('./rules/cssToJavaScript.js');
// Only uncomment for old v2 stylus
// const stylusToJavaScript = require('./rules/stylusToJavaScript.js');
const ReactRefreshWebpackPlugin = require('@pmmmwh/react-refresh-webpack-plugin');

// ~~ ENV VARS
const NODE_ENV = process.env.NODE_ENV;
const QUICK_BUILD = process.env.QUICK_BUILD;
const BUILD_NUM = process.env.CIRCLE_BUILD_NUM || '0';
const IS_COVERAGE = process.env.COVERAGE === 'true';

// read from ../version.txt
const VERSION_NUMBER = fs.readFileSync(path.join(__dirname, '../version.txt'), 'utf8') || '';

const COMMIT_HASH = fs.readFileSync(path.join(__dirname, '../commit.txt'), 'utf8') || '';

//
dotenv.config();

const defineValues = {
  /* Application */
  'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV),
  'process.env.NODE_DEBUG': JSON.stringify(process.env.NODE_DEBUG),
  'process.env.DEBUG': JSON.stringify(process.env.DEBUG),
  'process.env.PUBLIC_URL': JSON.stringify(process.env.PUBLIC_URL || '/'),
  'process.env.BUILD_NUM': JSON.stringify(BUILD_NUM),
  'process.env.VERSION_NUMBER': JSON.stringify(VERSION_NUMBER),
  'process.env.COMMIT_HASH': JSON.stringify(COMMIT_HASH),
  /* i18n */
  'process.env.USE_LOCIZE': JSON.stringify(process.env.USE_LOCIZE || ''),
  'process.env.LOCIZE_PROJECTID': JSON.stringify(process.env.LOCIZE_PROJECTID || ''),
  'process.env.LOCIZE_API_KEY': JSON.stringify(process.env.LOCIZE_API_KEY || ''),
  'process.env.REACT_APP_I18N_DEBUG': JSON.stringify(process.env.REACT_APP_I18N_DEBUG || ''),
  'process.env.TEST_ENV': JSON.stringify(process.env.TEST_ENV || ''),
  'process.env.REACT_APP_RIS_WORKLIST_URL': JSON.stringify(process.env.REACT_APP_RIS_WORKLIST_URL || ''),
  'process.env.REACT_APP_RIS_LOGIN_URL': JSON.stringify(process.env.REACT_APP_RIS_LOGIN_URL || ''),
  'process.env.REACT_APP_RIS_API_BASE': JSON.stringify(process.env.REACT_APP_RIS_API_BASE || ''),
  'process.env.REACT_APP_BACKEND_HOTKEY_URL': JSON.stringify(process.env.REACT_APP_BACKEND_HOTKEY_URL || ''),
};

// Only redefine updated values.  This avoids warning messages in the logs
if (!process.env.APP_CONFIG) {
  defineValues['process.env.APP_CONFIG'] = '';
}

/**
 * patch-package (/patches, applied by `yarn install`) edits files inside node_modules without
 * changing the package version, and webpack's filesystem cache treats node_modules packages as
 * unchanged while their version is the same. Without this key a build keeps the module from
 * before the patch (seen with @cornerstonejs/dicom-image-loader). Any change to /patches starts
 * a fresh cache (one full build). The cache does not notice changes of the build configuration
 * itself (Babel, browser targets, loader rules) either, so those files are part of the key.
 */
const CACHE_KEY_FILES = [
  '../babel.config.js',
  '../.browserslistrc',
  './webpack.base.js',
  './rules/transpileJavaScript.js',
  './rules/cssToJavaScript.js',
  './helpers/excludeNodeModulesExcept.js',
  '../platform/app/.webpack/webpack.pwa.js',
];

function getCacheVersion() {
  const patchesDir = path.resolve(__dirname, '../patches');
  try {
    const hash = require('crypto').createHash('sha256');
    fs.readdirSync(patchesDir)
      .sort()
      .forEach(name => {
        const patch = fs.readFileSync(path.join(patchesDir, name), 'utf8');
        hash.update(name);
        hash.update(patch);
        // The patched files as they are installed: a patch may be applied after the last build,
        // and webpack does not look for changes inside node_modules.
        for (const [, file] of patch.matchAll(/^\+\+\+ b\/(\S+)/gm)) {
          const installed = path.resolve(__dirname, '..', file);
          hash.update(fs.existsSync(installed) ? fs.readFileSync(installed) : file);
        }
      });
    CACHE_KEY_FILES.forEach(file => hash.update(fs.readFileSync(path.resolve(__dirname, file))));
    return `patches-${hash.digest('hex').slice(0, 16)}`;
  } catch (error) {
    return 'patches-none';
  }
}

module.exports = (env, argv, { SRC_DIR, ENTRY }) => {
  const mode = NODE_ENV === 'production' ? 'production' : 'development';
  const isProdBuild = NODE_ENV === 'production';
  const isQuickBuild = QUICK_BUILD === 'true';

  const config = {
    mode: isProdBuild ? 'production' : 'development',
    devtool: isProdBuild ? 'source-map' : 'cheap-module-source-map',
    entry: ENTRY,
    optimization: {
      // splitChunks: {
      //   // include all types of chunks
      //   chunks: 'all',
      // },
      //runtimeChunk: 'single',
      minimize: isProdBuild,
      // Production: drop the unused files of packages that declare themselves free of side
      // effects (lucide-react, date-fns...). Our own packages and Cornerstone are excluded from
      // this, see the `sideEffects: true` rule below.
      sideEffects: isProdBuild,
    },
    output: {
      // clean: true,
      publicPath: '/',
    },
    context: SRC_DIR,
    stats: {
      colors: true,
      hash: true,
      timings: true,
      assets: true,
      chunks: false,
      chunkModules: false,
      modules: false,
      children: false,
      warnings: true,
    },
    cache: {
      type: 'filesystem',
      version: getCacheVersion(),
    },
    module: {
      noParse: [/(dicomicc)/],
      rules: [
        ...(isProdBuild
          ? [
              {
                // Never drop a file of ours or of Cornerstone because nothing it exports is used:
                // some only register something (tools, loaders, styles).
                test: /[\\/](platform|extensions|modes|@cornerstonejs|@kitware)[\\/]/,
                exclude: /[\\/]node_modules[\\/](?!@cornerstonejs|@kitware|@ohif)/,
                sideEffects: true,
              },
            ]
          : [
              ...(IS_COVERAGE
                ? [
                    {
                      test: /\.[jt]sx?$/,
                      exclude: /node_modules/,
                      use: {
                        loader: 'babel-loader',
                        options: {
                          presets: ['@babel/preset-typescript', '@babel/preset-react'],
                          plugins: ['istanbul'],
                        },
                      },
                    },
                  ]
                : [
                    {
                      test: /\.[jt]sx?$/,
                      exclude: /node_modules/,
                      loader: 'babel-loader',
                      options: {
                        plugins: isProdBuild ? [] : ['react-refresh/babel'],
                      },
                    },
                  ]),
            ]),
        {
          test: /\.svg?$/,
          oneOf: [
            {
              use: [
                {
                  loader: '@svgr/webpack',
                  options: {
                    svgoConfig: {
                      plugins: [
                        {
                          name: 'preset-default',
                          params: {
                            overrides: {
                              removeViewBox: false,
                            },
                          },
                        },
                      ],
                    },
                    prettier: false,
                    svgo: true,
                    titleProp: true,
                  },
                },
              ],
              issuer: {
                and: [/\.(ts|tsx|js|jsx|md|mdx)$/],
              },
            },
          ],
        },
        transpileJavaScriptRule(mode),
        loadWebWorkersRule,
        // loadShadersRule,
        {
          test: /\.m?js/,
          resolve: {
            fullySpecified: false,
          },
        },
        cssToJavaScript,
        // Note: Only uncomment the following if you are using the old style of stylus in v2
        // Also you need to uncomment this platform/app/.webpack/rules/extractStyleChunks.js
        // stylusToJavaScript,
        {
          test: /\.wasm/,
          type: 'asset/resource',
        },
        {
          test: /\.(png|jpe?g|gif|svg)$/i,
          use: [
            {
              loader: 'file-loader',
              options: {
                name: 'assets/images/[name].[ext]',
              },
            },
          ],
        },
        {
          test: /\.(woff|woff2|eot|ttf|otf)$/i,
          type: 'asset/resource',
        },
      ], //.concat(vtkRules),
    },
    resolve: {
      mainFields: ['module', 'browser', 'main'],
      alias: {
        // Viewer project
        '@': path.resolve(__dirname, '../platform/app/src'),
        '@components': path.resolve(__dirname, '../platform/app/src/components'),
        '@hooks': path.resolve(__dirname, '../platform/app/src/hooks'),
        '@routes': path.resolve(__dirname, '../platform/app/src/routes'),
        '@state': path.resolve(__dirname, '../platform/app/src/state'),
      },
      // Which directories to search when resolving modules
      modules: [
        // Modules specific to this package
        path.resolve(__dirname, '../node_modules'),
        // Hoisted Yarn Workspace Modules
        path.resolve(__dirname, '../../../node_modules'),
        path.resolve(__dirname, '../platform/app/node_modules'),
        path.resolve(__dirname, '../platform/ui/node_modules'),
        SRC_DIR,
      ],
      // Attempt to resolve these extensions in order.
      extensions: ['.js', '.jsx', '.json', '.ts', '.tsx', '*'],
      // symlinked resources are resolved to their real path, not their symlinked location
      symlinks: true,
      fallback: {
        fs: false,
        path: false,
        zlib: false,
        buffer: require.resolve('buffer'),
      },
    },
    plugins: [
      new webpack.DefinePlugin(defineValues),
      new webpack.ProvidePlugin({
        Buffer: ['buffer', 'Buffer'],
      }),
      ...(isProdBuild ? [] : [new ReactRefreshWebpackPlugin({ overlay: false })]),
      // Uncomment to generate bundle analyzer
      // new BundleAnalyzerPlugin(),
    ],
  };

  if (isProdBuild) {
    config.optimization.minimizer = [
      new TerserJSPlugin({
        parallel: true,
        // Copied as is and already minified by their authors.
        exclude: /^(ort|dicom-microscopy-viewer)\//,
        terserOptions: {},
      }),
    ];
  }

  if (isQuickBuild) {
    config.optimization.minimize = false;
    config.devtool = false;
  }

  return config;
};
