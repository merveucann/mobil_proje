const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// expo-sqlite web sürümü .wasm dosyası kullanır, Metro'ya tanıtıyoruz
config.resolver.assetExts.push('wasm');

module.exports = config;