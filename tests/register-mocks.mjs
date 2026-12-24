import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const mockSecureStoreUrl = pathToFileURL(
  path.resolve(process.cwd(), 'tests/mocks/expo-secure-store.mjs')
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'expo-secure-store') {
      return { url: mockSecureStoreUrl, shortCircuit: true };
    }
    if (context.parentURL?.startsWith('file:///') && (specifier.startsWith('./') || specifier.startsWith('../'))) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const candidateTs = path.resolve(parentDir, `${specifier}.ts`);
      if (fs.existsSync(candidateTs)) {
        return { url: pathToFileURL(candidateTs).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

// Node 22+/26: react-native Flow 구문(import typeof) 회피용 테스트 스텁
import { createRequire } from 'node:module';
const __require = createRequire(import.meta.url);
const __origLoad = __require('node:module').Module._load;
__require('node:module').Module._load = function (request, parent, isMain) {
  if (request === 'react-native') {
    return {
      Platform: { OS: 'ios', select: (obj) => obj?.ios ?? obj?.default },
      NativeModules: {},
    };
  }
  return __origLoad.apply(this, arguments);
};
