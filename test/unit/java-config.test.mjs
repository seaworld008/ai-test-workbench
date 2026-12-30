import test from 'node:test';
import assert from 'node:assert/strict';
import { extractConfigHints } from '../../src/codemap/java-config.mjs';
import { buildJavaGraph } from '../../src/codemap/java-graph.mjs';
test('local configuration hints only keep static load-balanced Gateway service paths and Nacos presence', () => {
  const configHints=extractConfigHints([
    {relFile:'src/main/resources/bootstrap-prod.yml',text:[
      'spring:', '  cloud:', '    nacos:', '      discovery:', '        server-addr: http://localhost:1234',
      '      config:', '        username: admin', '        password: never-emit',
      '    gateway:', '      routes:', '        - id: menu', '          uri: lb://menu-service',
      '          predicates:', '            - Path=/api/menu/**,/api/settings/{item}',
      '          filters:', '            - AddRequestHeader=secret,never-emit',
      '        - id: external', '          uri: https://localhost:8080', '          predicates:',
      '            - Path=/external/**', '---','other:', '  routes:', '   - id: ignored','     uri: lb://wrong'
    ].join('\n')},
    {relFile:'application.properties',text:[
      'spring.cloud.gateway.server.webflux.routes[0].uri=lb://catalog',
      'spring.cloud.gateway.server.webflux.routes[0].id=catalog-route',
      'spring.cloud.gateway.server.webflux.routes[0].predicates[0]=Path=/catalog/**',
      'spring.cloud.nacos.config.server-addr=localhost:8848'
    ].join('\n')},
    {relFile:'NotSpring.java',text:'spring.cloud.nacos.config.server-addr=invalid'},
    {relFile:'secrets.yml',text:'spring.cloud.nacos.config.server-addr=invalid'}
  ]);
  const routes=buildJavaGraph({configHints}).routes;
  assert.equal(routes.filter(r=>r.kind==='nacos').length,2);
  const gateways=routes.filter(r=>r.kind==='gateway');
  assert.equal(gateways.length,2);
  assert.deepEqual(gateways.find(r=>r.id==='menu').paths,['/api/menu/**','/api/settings/{item}']);
  assert.equal(gateways.find(r=>r.id==='catalog-route').service,'catalog');
  assert.doesNotMatch(JSON.stringify(routes), /localhost|password|never-emit|wrong|external|invalid|secrets/);
});
test('dynamic, multiline, secret-bearing paths do not become declared routes',()=>{
  const found=extractConfigHints([{relFile:'application.yml',text:[
    'spring.cloud.gateway.routes[0].uri: lb://example',
    'spring.cloud.gateway.routes[0].predicates[0]: Path=/x?token=secret',
    'spring.cloud.gateway.routes[1].uri: lb://\${hidden}',
    'spring.cloud.gateway.routes[1].predicates[0]: Path=/service/**',
    'notes: |','  spring.cloud.nacos:','    user: hello',
  ].join('\n')}]);
  assert.deepEqual(found,[]);
});
