// @ts-check
import {
  extractJavaEntityDetails,
  extractJavaEnumDetails,
  extractPythonDataDetails,
  extractScheduledAnnotations,
  extractSqlDdlDetails,
  extractTsAndPrismaDetails,
  toSnakeCase,
} from './data-extractor.mjs';
import { extractPhpFileMeta } from './php-chain.mjs';
import { extractPhpEndpointsAndEntities } from './php-extractor.mjs';
import { extractPythonEndpointsAndEntities, extractSqlCreateTableNames } from './python-extractor.mjs';
import { convertBracketSegment, normalizeRoutePath } from './route-matcher.mjs';
import { stripJsComments } from './vue-extractor.mjs';
import { extractMybatisXmlEntities, extractSpringEndpointsAndEntities } from './spring-extractor.mjs';

/**
 * @typedef {{ method: string, path: string, file: string, framework: string, packageName?: string, packagePrefixes?: string[], aliasedPaths?: string[] }} BackendEndpoint
 * @typedef {{ table: string, file: string, source: string, namespace?: string }} DbEntity
 * @typedef {{ relFile: string, packageName: string, className: string, fqcn: string, imports: string[], superTypes: string[], fieldTypes: string[], isController: boolean, isService: boolean, isMapper: boolean, isEntity: boolean }} JavaFileMeta
 * @typedef {{ file: string, namespace: string, tables: string[] }} MybatisMapperMeta
 * @typedef {{ relFile: string, ext: string, text: string, tablePrefix?: string }} BackendAdapterContext
 * @typedef {{
 *   endpoints?: BackendEndpoint[], entities?: DbEntity[], javaMeta?: JavaFileMeta | null, mybatisMapper?: MybatisMapperMeta | null, phpMeta?: Record<string, any> | null,
 *   dataEntities?: import('./data-extractor.mjs').ExtractedDataEntity[],
 *   relations?: import('./data-extractor.mjs').ExtractedRelation[],
 *   domainEnums?: import('./data-extractor.mjs').ExtractedDomainEnum[],
 *   scheduledJobs?: import('./data-extractor.mjs').ExtractedScheduledJob[],
 * }} BackendAdapterResult
 * @typedef {{ id: string, description?: string, extract: (ctx: BackendAdapterContext) => BackendAdapterResult | null | undefined }} BackendCodeMapAdapter
 */

/** @param {string} source */
function exportedHttpMethods(source) {
  const code = stripJsComments(source, true);
  const methods = new Set();
  for (const m of code.matchAll(/\bexport\s+(?:(?:async\s+)?function|const|let|var)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) methods.add(m[1]);
  for (const m of code.matchAll(/\bexport\s*\{([^{}]*)\}/g)) {
    for (const binding of m[1].split(',')) {
      const named = binding.trim().match(/^(?:[\w$]+\s+as\s+)?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/);
      if (named) methods.add(named[1]);
    }
  }
  return methods.size ? [...methods] : ['ANY'];
}

/** @type {BackendCodeMapAdapter[]} */
export const BUILTIN_BACKEND_ADAPTERS = [
  {
    id: 'meta-framework-api',
    description: 'Next.js App API routes & SvelteKit +server endpoints',
    extract({ relFile, text }) {
      /** @type {BackendEndpoint[]} */
      const endpoints = [];
      const nextApi = relFile.match(/^(?:src\/)?app\/(api\/.+)\/route\.[jt]sx?$/i);
      if (nextApi) {
        const converted = nextApi[1].split('/').map(convertBracketSegment).join('/');
        for (const method of exportedHttpMethods(text)) endpoints.push({ method, path: normalizeRoutePath(`/${converted}`), file: relFile, framework: 'nextjs-api' });
      }
      const skApi = relFile.match(/^(?:src\/)?routes\/(api(?:\/.*)?)\/\+server\.[jt]s$/i);
      if (skApi) {
        const converted = skApi[1]
          .split('/')
          .filter((s) => s && !s.startsWith('('))
          .map(convertBracketSegment)
          .join('/');
        for (const method of exportedHttpMethods(text)) endpoints.push({ method, path: normalizeRoutePath(`/${converted}`), file: relFile, framework: 'sveltekit-api' });
      }
      return { endpoints };
    },
  },
  {
    id: 'spring',
    description: 'Java/Kotlin Spring MVC mappings (class header/body split, @FeignClient skip) & JPA/MyBatis entities/enums/jobs',
    extract({ relFile, ext, text }) {
      const base = extractSpringEndpointsAndEntities(relFile, ext, text);
      if (ext !== '.java' && ext !== '.kt') return base;
      const dataEntities = extractJavaEntityDetails(relFile, text);
      const domainEnums = extractJavaEnumDetails(relFile, text);
      const scheduledJobs = extractScheduledAnnotations(relFile, text);
      if (!base && dataEntities.length === 0 && domainEnums.length === 0 && scheduledJobs.length === 0) return null;
      return { ...(base || {}), dataEntities, domainEnums, scheduledJobs };
    },
  },
  {
    id: 'mybatis-xml',
    description: 'MyBatis *Mapper.xml namespace & SQL table entity extractor',
    extract({ relFile, ext, text }) {
      const out = extractMybatisXmlEntities(relFile, ext, text);
      if (!out) return null;
      return { entities: out.entities, mybatisMapper: out.mapper };
    },
  },
  {
    id: 'node-backend',
    description: 'Express/Fastify/Hono, raw Node HTTP, NestJS & TypeORM @Entity',
    extract({ relFile, ext, text }) {
      if (ext !== '.ts' && ext !== '.js' && ext !== '.mjs' && ext !== '.cjs') return null;
      /** @type {BackendEndpoint[]} */
      const endpoints = [];
      /** @type {DbEntity[]} */
      const entities = [];
      const ctrlMatch = text.match(/@Controller\s*\(\s*['"]([^'"]*)['"]/);
      const ctrlPrefix = ctrlMatch ? `/${ctrlMatch[1].replace(/^\/|\/$/g, '')}` : '';
      for (const m of text.matchAll(/\b(?:app|router|api)\.(get|post|put|delete|patch|all)\s*\(\s*['"`]([^'"`]+)['"`]/g)) {
        const meth = m[1].toLowerCase() === 'all' ? 'ANY' : m[1].toUpperCase();
        endpoints.push({ method: meth, path: normalizeRoutePath(m[2]), file: relFile, framework: 'express/fastify' });
      }
      for (const m of text.matchAll(/\bpathname\s*===\s*['"`](\/[^'"`]+)['"`]/g)) {
        if (m[1].startsWith('/api/')) {
          endpoints.push({ method: 'ANY', path: normalizeRoutePath(m[1]), file: relFile, framework: 'node-http' });
        }
      }
      for (const m of text.matchAll(/@(Get|Post|Put|Delete|Patch)\s*\(\s*['"]([^'"]*)['"]/g)) {
        endpoints.push({
          method: m[1].toUpperCase(),
          path: normalizeRoutePath(`${ctrlPrefix}/${m[2].replace(/^\//, '')}`),
          file: relFile,
          framework: 'nestjs',
        });
      }
      /** @type {Set<string>} */
      const seenTables = new Set();
      for (const m of text.matchAll(/@Entity\s*\(([^)]*)\)/g)) {
        const args = m[1].trim();
        const named = args.match(/^['"]([a-zA-Z0-9_.]+)['"]/) || args.match(/\bname\s*:\s*['"]([a-zA-Z0-9_.]+)['"]/);
        let table = named ? named[1] : '';
        if (!table) {
          const offset = (m.index ?? 0) + m[0].length;
          const after = text.slice(offset, offset + 240);
          const cls = after.match(
            /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/|@[A-Za-z0-9_.]+(?:\([^)]*\))?|\b(?:export|default|abstract)\b)*\bclass\s+([A-Za-z_][A-Za-z0-9_]*)/
          );
          if (cls) table = toSnakeCase(cls[1]);
        }
        if (table && !seenTables.has(table)) {
          seenTables.add(table);
          entities.push({ table, file: relFile, source: 'typeorm' });
        }
      }
      const tsMeta = extractTsAndPrismaDetails(relFile, ext, text);
      return { endpoints, entities, dataEntities: tsMeta.dataEntities, relations: tsMeta.relations, domainEnums: tsMeta.domainEnums };
    },
  },
  {
    id: 'drizzle-orm',
    description: 'Drizzle ORM pgTable / mysqlTable / sqliteTable schema definitions',
    extract({ relFile, ext, text }) {
      if (ext !== '.ts' && ext !== '.js' && ext !== '.mjs') return null;
      /** @type {DbEntity[]} */
      const entities = [];
      for (const m of text.matchAll(/\b(?:pgTable|mysqlTable|sqliteTable)\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/g)) {
        entities.push({ table: m[1], file: relFile, source: 'drizzle' });
      }
      return { entities };
    },
  },
  {
    id: 'python',
    description: 'Python FastAPI / Flask / Blueprint / aiohttp / Starlette / Django routes & ORM/DDL entities',
    extract({ relFile, ext, text }) {
      if (ext !== '.py') return null;
      const base = extractPythonEndpointsAndEntities({ relFile, text });
      const rich = extractPythonDataDetails(relFile, text);
      return { ...(base || {}), ...rich };
    },
  },
  {
    id: 'go',
    description: 'Go Gin/Echo/Chi route calls & net/http HandleFunc (incl. Go 1.22 method prefixes)',
    extract({ relFile, ext, text }) {
      if (ext !== '.go') return null;
      /** @type {BackendEndpoint[]} */
      const endpoints = [];
      for (const m of text.matchAll(/\b(?:r|router|e|g|api|v\d+|mux)\.(GET|POST|PUT|DELETE|PATCH)\s*\(\s*["']([^"']+)["']/g)) {
        endpoints.push({
          method: m[1].toUpperCase(),
          path: normalizeRoutePath(m[2]).replace(/\{([^}]+)\}/g, ':$1'),
          file: relFile,
          framework: 'go',
        });
      }
      for (const m of text.matchAll(/\b(?:http|mux)\.HandleFunc\s*\(\s*["']([^"']+)["']/g)) {
        const raw = m[1].trim();
        const pref = raw.match(/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+(\S+)$/i);
        const method = pref ? pref[1].toUpperCase() : 'ANY';
        const routePart = pref ? pref[2] : raw;
        endpoints.push({
          method,
          path: normalizeRoutePath(routePart).replace(/\{([^}]+)\}/g, ':$1'),
          file: relFile,
          framework: 'go-http',
        });
      }
      return { endpoints };
    },
  },
  {
    id: 'php',
    description: 'PHP ThinkPHP/FastAdmin convention controllers, Model/Db entities, ORM relations, Laravel routes & domain enums',
    extract({ relFile, ext, text, tablePrefix }) {
      if (ext !== '.php') return null;
      const out = extractPhpEndpointsAndEntities({ relFile, text, tablePrefix: tablePrefix || '' });
      return {
        endpoints: out.endpoints,
        entities: out.entities,
        dataEntities: out.dataEntities,
        relations: out.relations,
        domainEnums: out.enums,
        phpMeta: extractPhpFileMeta(relFile, text, tablePrefix || ''),
      };
    },
  },
  {
    id: 'prisma',
    description: 'Prisma schema model & @relation declarations',
    extract({ relFile, ext, text }) {
      if (ext !== '.prisma') return null;
      const tsMeta = extractTsAndPrismaDetails(relFile, ext, text);
      const entities = tsMeta.dataEntities.map((d) => ({ table: d.table, file: relFile, source: 'prisma' }));
      return { entities, dataEntities: tsMeta.dataEntities, relations: tsMeta.relations, domainEnums: tsMeta.domainEnums };
    },
  },
  {
    id: 'sql',
    description: 'SQL CREATE TABLE DDL declarations, column comments & REFERENCES foreign keys',
    extract({ relFile, ext, text }) {
      if (ext !== '.sql') return null;
      const ddl = extractSqlDdlDetails(relFile, text);
      const entities = extractSqlCreateTableNames(text).map((table) => ({ table, file: relFile, source: 'sql' }));
      return { entities, dataEntities: ddl.dataEntities, relations: ddl.relations };
    },
  },
];
