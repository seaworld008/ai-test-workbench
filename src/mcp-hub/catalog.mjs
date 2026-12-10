// @ts-check
import { WORKBENCH_VERSION } from '../core/version.mjs';

export const MCP_PILLARS = [
  'orchestrator',
  'browser',
  'code-intelligence',
  'observability',
  'database',
  'middleware',
  'performance',
  'api-contract',
];

export const MCP_PILLAR_LABELS = Object.freeze({
  orchestrator: { zh: '编排与治理中枢', en: 'Orchestrator & Governance' },
  browser: { zh: '浏览器自动化', en: 'Browser Automation' },
  'code-intelligence': { zh: '代码图谱智能', en: 'Code Graph Intelligence' },
  observability: { zh: '可观测性追踪', en: 'Observability & Tracing' },
  database: { zh: '只读数据库', en: 'Read-Only Database' },
  middleware: { zh: '只读中间件', en: 'Read-Only Middleware' },
  performance: { zh: '性能与压测', en: 'Performance & Load' },
  'api-contract': { zh: '接口契约', en: 'API Contract' },
});

/**
 * 8-Pillar System MCP Presets with Supply-Chain Version Pinning (`S-06`) and
 * 3-Tier Risk Classification (`riskLevel: 'read' | 'local-write' | 'remote-effect'`, `S-07`).
 */
export const MCP_PRESETS = {
  'ai-test-workbench': {
    pillar: 'orchestrator',
    description:
      'AI Test Workbench native MCP Server (4 read-only query tools + 13 tools writing local QA state; remote SUT stays default-deny read-only)',
    command: 'npx',
    args: [`--package=ai-test-workbench@${WORKBENCH_VERSION}`, 'ai-test-workbench', 'mcp-serve'],
    pinnedVersion: WORKBENCH_VERSION,
    riskLevel: 'local-write',
    readonly: false,
    envTemplate: {},
  },
  'playwright-test': {
    pillar: 'browser',
    description: 'Playwright built-in Test Agents MCP server (Planner / Generator / Healer)',
    command: 'npx',
    args: ['playwright@1.65.2', 'run-test-mcp-server'],
    pinnedVersion: '1.65.2',
    riskLevel: 'local-write',
    readonly: false,
    envTemplate: {},
  },
  'chrome-devtools': {
    pillar: 'browser',
    description: 'Chrome DevTools Protocol live DOM, console, network & performance trace inspection',
    command: 'npx',
    args: ['-y', 'chrome-devtools-mcp@1.16.0', '--no-usage-statistics'],
    pinnedVersion: '1.16.0',
    riskLevel: 'local-write',
    readonly: false,
    envTemplate: {},
  },
  'codebase-memory-mcp': {
    pillar: 'code-intelligence',
    description:
      'Local-first AST & call-graph knowledge graph sidecar (writes local SQLite graph DB only; zero remote SUT writes; --ui=false enforced)',
    command: 'codebase-memory-mcp',
    args: ['--ui=false'],
    pinnedVersion: '0.13.0',
    riskLevel: 'local-write',
    readonly: false,
    transport: 'stdio',
    offlineCapable: true,
    nativeBinary: true,
    env: {
      CBM_RUNTIME_DIR: '${CBM_RUNTIME_DIR}',
      CBM_CACHE_DIR: '${CBM_CACHE_DIR}',
      CBM_ALLOWED_ROOT: '${CBM_ALLOWED_ROOT}',
    },
    envTemplate: {
      CBM_RUNTIME_DIR: '~/.aitw/cbm/r',
      CBM_CACHE_DIR: '~/.aitw/cbm/c',
      CBM_ALLOWED_ROOT: '.',
    },
  },
  grafana: {
    pillar: 'observability',
    description: 'Read-only Grafana dashboards, alerts & correlated Prometheus/Loki datasource queries',
    command: 'uvx',
    args: ['mcp-grafana==2.2.0', '--disable-write'],
    pinnedVersion: '2.2.0',
    riskLevel: 'read',
    readonly: true,
    env: {
      GRAFANA_URL: '${GRAFANA_URL}',
      GRAFANA_SERVICE_ACCOUNT_TOKEN: '${GRAFANA_SERVICE_ACCOUNT_TOKEN}',
    },
    envTemplate: {
      GRAFANA_URL: 'https://grafana.staging.internal',
      GRAFANA_SERVICE_ACCOUNT_TOKEN: 'glsa_replace_with_readonly_viewer_token',
    },
  },
  prometheus: {
    pillar: 'observability',
    description: 'Read-only PromQL metrics queries (latency P95/P99, CPU, DB pool saturation, 5xx rates)',
    command: 'uvx',
    args: ['prometheus-mcp-server==1.6.2'],
    pinnedVersion: '1.6.2',
    riskLevel: 'read',
    readonly: true,
    env: {
      PROMETHEUS_URL: '${PROMETHEUS_URL}',
    },
    envTemplate: {
      PROMETHEUS_URL: 'https://prometheus.staging.internal',
    },
  },
  loki: {
    pillar: 'observability',
    description: 'Read-only LogQL microservice log search via official Grafana MCP Loki toolset (correlated by traceId)',
    command: 'uvx',
    args: ['mcp-grafana==2.2.0', '--disable-write', '--enabled-tools=loki'],
    pinnedVersion: '2.2.0',
    riskLevel: 'read',
    readonly: true,
    env: {
      GRAFANA_URL: '${GRAFANA_URL}',
      GRAFANA_SERVICE_ACCOUNT_TOKEN: '${GRAFANA_SERVICE_ACCOUNT_TOKEN}',
    },
    envTemplate: {
      GRAFANA_URL: 'https://grafana.staging.internal',
      GRAFANA_SERVICE_ACCOUNT_TOKEN: 'glsa_replace_with_readonly_viewer_token',
    },
  },
  sentry: {
    pillar: 'observability',
    description: 'Sentry exception stack traces, breadcrumbs, and frontend/backend issue correlation',
    command: 'npx',
    args: ['-y', '@sentry/mcp-server@0.29.0'],
    pinnedVersion: '0.29.0',
    riskLevel: 'read',
    readonly: true,
    env: {
      SENTRY_ACCESS_TOKEN: '${SENTRY_ACCESS_TOKEN}',
      SENTRY_HOST: '${SENTRY_HOST}',
    },
    envTemplate: {
      SENTRY_HOST: 'https://sentry.staging.internal',
      SENTRY_ACCESS_TOKEN: 'sntrys_replace_with_read_scoped_token',
    },
  },
  'postgres-readonly': {
    pillar: 'database',
    description:
      'PostgreSQL read-only SQL verification via maintained DBHub (--readonly; MUST also enforce read-only DB role)',
    command: 'npx',
    args: ['-y', '@bytebase/dbhub@0.15.0', '--readonly', '--dsn', '${POSTGRES_READONLY_URL}'],
    pinnedVersion: '0.15.0',
    riskLevel: 'read',
    readonly: true,
    envTemplate: {
      POSTGRES_READONLY_URL: 'postgresql://qa_readonly:change_me@staging-db.internal:5432/app_staging',
    },
  },
  'mysql-readonly': {
    pillar: 'database',
    description:
      'MySQL read-only inspection (INSERT/UPDATE/DELETE disabled; MUST also enforce SELECT-only DB user)',
    command: 'npx',
    args: ['-y', '@benborla29/mcp-server-mysql@2.0.9'],
    pinnedVersion: '2.0.9',
    riskLevel: 'read',
    readonly: true,
    env: {
      MYSQL_HOST: '${MYSQL_HOST}',
      MYSQL_PORT: '${MYSQL_PORT}',
      MYSQL_USER: '${MYSQL_READONLY_USER}',
      MYSQL_PASS: '${MYSQL_READONLY_PASS}',
      MYSQL_DB: '${MYSQL_DB}',
      ALLOW_INSERT_OPERATION: 'false',
      ALLOW_UPDATE_OPERATION: 'false',
      ALLOW_DELETE_OPERATION: 'false',
    },
    envTemplate: {
      MYSQL_HOST: 'staging-mysql.internal',
      MYSQL_PORT: '3306',
      MYSQL_READONLY_USER: 'qa_readonly',
      MYSQL_READONLY_PASS: 'change_me',
      MYSQL_DB: 'app_staging',
    },
  },
  'redis-readonly': {
    pillar: 'middleware',
    description: 'Redis cache, session & queue key inspection (requires a read-only Redis ACL user)',
    command: 'uvx',
    args: ['redis-mcp-server==0.5.1'],
    pinnedVersion: '0.5.1',
    riskLevel: 'read',
    readonly: true,
    env: {
      REDIS_HOST: '${REDIS_READONLY_HOST}',
      REDIS_PORT: '${REDIS_READONLY_PORT}',
      REDIS_USERNAME: '${REDIS_READONLY_USERNAME}',
      REDIS_PWD: '${REDIS_READONLY_PASSWORD}',
      REDIS_SSL: '${REDIS_READONLY_SSL}',
    },
    envTemplate: {
      REDIS_READONLY_HOST: 'staging-redis.internal',
      REDIS_READONLY_PORT: '6379',
      REDIS_READONLY_USERNAME: 'qa_readonly',
      REDIS_READONLY_PASSWORD: 'change_me',
      REDIS_READONLY_SSL: 'true',
    },
  },
  k6: {
    pillar: 'performance',
    description: 'Official Grafana k6 MCP container for load, stress & soak script execution (remote-effect: staging only)',
    command: 'docker',
    args: ['run', '-i', '--rm', '-e', 'K6_PROMETHEUS_RW_SERVER_URL', 'grafana/mcp-k6:0.7.2'],
    pinnedVersion: '0.7.2',
    riskLevel: 'remote-effect',
    readonly: false,
    envTemplate: {
      K6_PROMETHEUS_RW_SERVER_URL: 'https://prometheus.staging.internal/api/v1/write',
    },
  },
  'openapi-contract': {
    pillar: 'api-contract',
    description: 'OpenAPI / Swagger live schema reader for automated contract drift detection',
    command: 'npx',
    args: ['-y', 'openapi-mcp-server@2.1.0', '${OPENAPI_SPEC_URL}'],
    pinnedVersion: '2.1.0',
    riskLevel: 'read',
    readonly: true,
    envTemplate: {
      OPENAPI_SPEC_URL: 'https://staging-api.internal/v3/api-docs',
    },
  },
  gitlab: {
    pillar: 'orchestrator',
    description: 'Self-hosted GitLab read-only repository, MR diff & CI pipeline inspector (GITLAB_READ_ONLY_MODE=true)',
    command: 'npx',
    args: ['-y', '@zereight/mcp-gitlab@2.0.14'],
    pinnedVersion: '2.0.14',
    riskLevel: 'read',
    readonly: true,
    env: {
      GITLAB_API_URL: '${GITLAB_API_URL}',
      GITLAB_PERSONAL_ACCESS_TOKEN: '${GITLAB_TOKEN}',
      GITLAB_READ_ONLY_MODE: 'true',
    },
    envTemplate: {
      GITLAB_API_URL: 'https://gitlab.staging.internal/api/v4',
      GITLAB_TOKEN: 'glpat_replace_with_read_api_token',
    },
  },
  mysql: {
    pillar: 'database',
    description:
      'Self-hosted MySQL read-only inspection (INSERT/UPDATE/DELETE disabled; MUST also enforce SELECT-only DB user)',
    command: 'npx',
    args: ['-y', '@benborla29/mcp-server-mysql@2.0.9'],
    pinnedVersion: '2.0.9',
    riskLevel: 'read',
    readonly: true,
    env: {
      MYSQL_HOST: '${MYSQL_HOST}',
      MYSQL_PORT: '${MYSQL_PORT}',
      MYSQL_USER: '${MYSQL_READONLY_USER}',
      MYSQL_PASS: '${MYSQL_READONLY_PASS}',
      MYSQL_DB: '${MYSQL_DB}',
      ALLOW_INSERT_OPERATION: 'false',
      ALLOW_UPDATE_OPERATION: 'false',
      ALLOW_DELETE_OPERATION: 'false',
    },
    envTemplate: {
      MYSQL_HOST: 'staging-mysql.internal',
      MYSQL_PORT: '3306',
      MYSQL_READONLY_USER: 'qa_readonly',
      MYSQL_READONLY_PASS: 'change_me',
      MYSQL_DB: 'app_staging',
    },
  },
  victorialogs: {
    pillar: 'observability',
    description: 'Self-hosted VictoriaLogs read-only LogsQL search correlated by traceId',
    command: 'docker',
    args: ['run', '-i', '--rm', '-e', 'VL_INSTANCE_ENTRYPOINT', '-e', 'VL_INSTANCE_BEARER_TOKEN', 'ghcr.io/victoriametrics/mcp-victorialogs:v1.11.0'],
    pinnedVersion: '1.11.0',
    riskLevel: 'read',
    readonly: true,
    env: {
      VL_INSTANCE_ENTRYPOINT: '${VICTORIALOGS_URL}',
      VL_INSTANCE_BEARER_TOKEN: '${VICTORIALOGS_TOKEN}',
    },
    envTemplate: {
      VICTORIALOGS_URL: 'https://victorialogs.staging.internal',
      VICTORIALOGS_TOKEN: 'vl_replace_with_readonly_token',
    },
  },
  skywalking: {
    pillar: 'observability',
    description: 'Apache SkyWalking read-only trace inspector (install the pinned swmcp binary on PATH)',
    command: 'swmcp',
    args: ['stdio', '--read-only'],
    pinnedVersion: '0.2.0',
    riskLevel: 'read',
    readonly: true,
    env: {
      SW_URL: '${SKYWALKING_OAP_URL}',
      SW_USERNAME: '${SKYWALKING_USERNAME}',
      SW_PASSWORD: '${SKYWALKING_PASSWORD}',
    },
    envTemplate: {
      SKYWALKING_OAP_URL: 'https://skywalking.staging.internal/graphql',
      SKYWALKING_USERNAME: 'qa_readonly',
      SKYWALKING_PASSWORD: 'change_me',
    },
  },
};

export const MCP_PROFILES = {
  minimal: ['ai-test-workbench', 'playwright-test', 'chrome-devtools'],
  observability: ['ai-test-workbench', 'playwright-test', 'grafana', 'prometheus', 'loki', 'sentry', 'victorialogs', 'skywalking'],
  'data-verify': ['ai-test-workbench', 'playwright-test', 'postgres-readonly', 'mysql-readonly', 'mysql', 'redis-readonly'],
  perf: ['ai-test-workbench', 'playwright-test', 'chrome-devtools', 'prometheus', 'k6'],
  'enterprise-selfhosted': [
    'ai-test-workbench',
    'playwright-test',
    'codebase-memory-mcp',
    'gitlab',
    'mysql',
    'victorialogs',
    'skywalking',
  ],
  'full-link': Object.keys(MCP_PRESETS),
};

export function getMcpPresetsSummary() {
  return {
    pillars: MCP_PILLARS,
    pillarLabels: MCP_PILLAR_LABELS,
    profiles: MCP_PROFILES,
    presets: Object.fromEntries(
      Object.entries(MCP_PRESETS).map(([k, v]) => [
        k,
        {
          pillar: v.pillar,
          riskLevel: v.riskLevel,
          pinnedVersion: v.pinnedVersion,
          readonly: v.readonly,
          command: v.command,
          args: v.args,
          description: v.description,
          ...('transport' in v ? { transport: v.transport } : {}),
          ...('offlineCapable' in v ? { offlineCapable: v.offlineCapable } : {}),
          ...('nativeBinary' in v ? { nativeBinary: v.nativeBinary } : {}),
        },
      ])
    ),
  };
}
