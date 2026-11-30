import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',contents:'export * from "./jasnaPreprocess";export * from "./jasnaPresets";'},bundle:true,write:false,platform:'node',format:'esm'});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
assert.equal(api.validateJasnaPreprocess(),undefined);
for(const value of [{mode:'tiles',tileSize:''},{mode:'tiles',tileSize:256,overlap:256},{mode:'tiles',overlap:0,feather:1},{mode:'regions',padding:900}])assert.ok(api.validateJasnaPreprocess(value));
assert.equal(api.validateJasnaPreprocess({mode:'tiles',tileSize:512,overlap:64,feather:16}),undefined);
assert.equal(api.jasnaEffectivePreprocess({mode:'none',tileSize:999}),undefined);
assert.deepEqual(api.jasnaEffectivePreprocess({mode:'regions',padding:64}),{mode:'regions',version:2,padding:64,minimumSize:512,feather:32});
const options={steps:25,strength:.6,seed:111,model:'basicvsrpp',secondary:'none'};
assert.equal(api.jasnaOptionsSignature(options),api.jasnaOptionsSignature({...options,preprocess:api.defaultJasnaPreprocess,cli:{'--fp16':true}}));
assert.notEqual(api.jasnaOptionsSignature(options),api.jasnaOptionsSignature({...options,preprocess:{mode:'tiles'}}));
console.log('Jasna preprocessing checks passed: defaults, numeric bounds, active parameters and configuration change signatures.');

assert.equal(api.validateJasnaPreprocess({mode:'hybrid',minimumSize:512}),undefined);
assert.deepEqual(api.jasnaPreprocessKeys(api.getJasnaPreprocess({mode:'hybrid'})),['padding','minimumSize','feather']);
assert.notEqual(api.jasnaOptionsSignature({...options,preprocess:{mode:'hybrid'}}),api.jasnaOptionsSignature({...options,preprocess:{mode:'regions'}}));

assert.equal(api.jasnaEffectivePreprocess({mode:'hybrid'}).version,3);

assert.equal(api.validateJasnaPreprocess({mode:'regions',smallRegionRetry:'true'}).key,'smallRegionRetry');
assert.deepEqual(api.jasnaEffectivePreprocess({mode:'regions',smallRegionRetry:true}),{mode:'regions',version:3,smallRegionRetry:true,padding:96,minimumSize:512,feather:32});
assert.equal(api.jasnaEffectivePreprocess({mode:'hybrid',smallRegionRetry:true}).version,4);
assert.equal(api.jasnaEffectivePreprocess({mode:'tiles',smallRegionRetry:true}).smallRegionRetry,undefined);
assert.equal(api.jasnaOptionsSignature(options),api.jasnaOptionsSignature({...options,preprocess:{smallRegionRetry:false}}));
assert.notEqual(api.jasnaOptionsSignature({...options,preprocess:{mode:'regions'}}),api.jasnaOptionsSignature({...options,preprocess:{mode:'regions',smallRegionRetry:true}}));
assert.equal(api.validateJasnaPreprocess({mode:'remosaic'}),undefined);
assert.deepEqual(api.jasnaEffectivePreprocess({mode:'remosaic'}),{mode:'remosaic',version:2,context:'grid',padding:96,minimumSize:256,feather:32,mosaicBlockSize:8,mosaicRetryExpansion:16});
for(const value of [{mode:'remosaic',mosaicBlockSize:''},{mode:'remosaic',mosaicBlockSize:1},{mode:'remosaic',mosaicBlockSize:129},{mode:'remosaic',mosaicRetryExpansion:-1},{mode:'remosaic',mosaicRetryExpansion:129}])assert.ok(api.validateJasnaPreprocess(value));
assert.notEqual(api.jasnaOptionsSignature({...options,preprocess:{mode:'remosaic',mosaicBlockSize:8}}),api.jasnaOptionsSignature({...options,preprocess:{mode:'remosaic',mosaicBlockSize:16}}));

assert.equal(api.validateJasnaPreprocess({mode:'regions',gridRetry:'true'}).key,'gridRetry');
assert.deepEqual(api.jasnaEffectivePreprocess({mode:'regions',smallRegionRetry:true,gridRetry:true}),{mode:'regions',version:4,smallRegionRetry:true,gridRetry:true,padding:96,minimumSize:512,feather:32});
assert.equal(api.jasnaEffectivePreprocess({mode:'hybrid',gridRetry:true}).version,5);
assert.equal(api.jasnaEffectivePreprocess({mode:'remosaic',gridRetry:true}).gridRetry,undefined);
assert.equal(api.jasnaOptionsSignature(options),api.jasnaOptionsSignature({...options,preprocess:{gridRetry:false}}));
assert.notEqual(api.jasnaOptionsSignature({...options,preprocess:{mode:'regions'}}),api.jasnaOptionsSignature({...options,preprocess:{mode:'regions',gridRetry:true}}));

assert.deepEqual(api.jasnaEffectivePreprocess({mode:'regions',context:'grid'}),{mode:'regions',version:5,context:'grid',padding:96,minimumSize:256,feather:32});
assert.equal(api.validateJasnaPreprocess({mode:'remosaic',mosaicRetryExpansion:0}),undefined);
assert.equal(api.validateJasnaPreprocess({mode:'regions',context:'bad'}).key,'context');
assert.equal(api.validateJasnaPreprocess({mode:'hybrid',context:'grid'}).key,'context');
assert.equal(api.jasnaEffectivePreprocess({mode:'regions',context:'grid',gridRetry:true,smallRegionRetry:true}).gridRetry,undefined);
assert.notEqual(api.jasnaOptionsSignature({...options,preprocess:{mode:'regions',context:'grid'}}),api.jasnaOptionsSignature({...options,preprocess:{mode:'regions',context:'regions'}}));

const fallback={mode:'regions',context:'regions',padding:96,minimumSize:256,feather:32,remosaicFallback:true,mosaicBlockSize:8,fallbackExpansion:0};
assert.equal(api.validateJasnaPreprocess(fallback),undefined);
assert.deepEqual(api.jasnaEffectivePreprocess(fallback),{mode:'regions',version:6,remosaicFallback:true,padding:96,minimumSize:256,feather:32,mosaicBlockSize:8,fallbackExpansion:0});
for(const change of [{context:'grid'},{mode:'remosaic'},{gridRetry:true},{smallRegionRetry:true},{remosaicFallback:'true'},{fallbackExpansion:129}])assert.ok(api.validateJasnaPreprocess({...fallback,...change}));
assert.equal(api.jasnaOptionsSignature(options),api.jasnaOptionsSignature({...options,preprocess:{remosaicFallback:false}}));
assert.notEqual(api.jasnaOptionsSignature({...options,preprocess:fallback}),api.jasnaOptionsSignature({...options,preprocess:{...fallback,fallbackExpansion:16}}));
