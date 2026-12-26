import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const VALID_HIT_POLICIES = new Set(['FIRST', 'UNIQUE', 'PRIORITY', 'COLLECT']);
const VALID_OPERATORS = new Set([
  'EQUALS',
  'NOT_EQUALS',
  'GREATER_THAN',
  'GREATER_OR_EQUAL',
  'LESS_THAN',
  'LESS_OR_EQUAL',
  'IN',
  'CONTAINS',
]);
const FORBIDDEN_SECRET_PATTERNS = [
  /^\s*password\s*:/im,
  /^\s*maskingSalt\s*:/im,
  /SASL_JAAS_CONFIG/i,
  /BEGIN [A-Z ]*PRIVATE KEY/,
];

const errors = [];
const assert = (cond, msg) => {
  if (!cond) errors.push(msg);
};

function readYamlScalar(text, key) {
  const match = text.match(new RegExp(`^${key}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm'));
  return match ? match[1].trim() : null;
}

function readYamlNestedScalar(text, section, key) {
  const blockMatch = text.match(new RegExp(`^${section}:\\s*\\r?\\n((?:(?:  |\\s*#).*\\r?\\n?)*)`, 'm'));
  if (!blockMatch) return null;
  const match = blockMatch[1].match(new RegExp(`^\\s+${key}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm'));
  return match ? match[1].trim() : null;
}

function readYamlFieldNames(text, section) {
  const blockMatch = text.match(new RegExp(`^${section}:\\s*\\r?\\n((?:  .*\\r?\\n?)*)`, 'm'));
  if (!blockMatch) return [];
  const names = [];
  for (const m of blockMatch[1].matchAll(/^\s*-\s*name:\s*["']?([A-Za-z0-9_]+)["']?/gm)) {
    names.push(m[1]);
  }
  return names;
}

// 1. engine.yaml
const engineYamlPath = join(ROOT, 'engine.yaml');
assert(existsSync(engineYamlPath), 'Arquivo obrigatório ausente: engine.yaml');
if (errors.length > 0) finish();

const engineYaml = readFileSync(engineYamlPath, 'utf-8');
const engineKey = readYamlScalar(engineYaml, 'engineKey');
const engineType = readYamlScalar(engineYaml, 'engineType');
const tenantId = readYamlScalar(engineYaml, 'tenantId');
const inputFields = readYamlFieldNames(engineYaml, 'inputFields');
const outputFields = readYamlFieldNames(engineYaml, 'outputFields');

assert(engineKey && /^[a-z0-9][a-z0-9-]{2,62}$/.test(engineKey), `engineKey inválido em engine.yaml: ${engineKey}`);
assert(engineType === 'NATIVE' || engineType === 'APACHE_KIE_DMN', `engineType inválido em engine.yaml: ${engineType}`);
assert(Boolean(tenantId), 'tenantId obrigatório em engine.yaml');
assert(inputFields.length > 0, 'engine.yaml deve declarar ao menos 1 campo em inputFields');
assert(outputFields.length > 0, 'engine.yaml deve declarar ao menos 1 campo em outputFields');

const inputSet = new Set(inputFields);
const outputSet = new Set(outputFields);

// 2. Regras (NATIVE: rules/<engineKey>.json | DMN: rules/<engineKey>.dmn)
if (engineType === 'NATIVE') {
  const rulesPath = join(ROOT, 'rules', `${engineKey}.json`);
  assert(existsSync(rulesPath), `Arquivo de regras ausente: rules/${engineKey}.json`);
  if (existsSync(rulesPath)) {
    let table;
    try {
      table = JSON.parse(readFileSync(rulesPath, 'utf-8'));
    } catch (err) {
      assert(false, `JSON inválido em rules/${engineKey}.json: ${err.message}`);
    }
    if (table) {
      assert(VALID_HIT_POLICIES.has(table.hitPolicy), `hitPolicy inválido: ${table.hitPolicy}`);
      assert(Array.isArray(table.rules) && table.rules.length > 0, 'rules[] deve conter ao menos 1 regra');
      const seenIds = new Set();
      let fallbacks = 0;
      for (const r of table.rules || []) {
        assert(typeof r.id === 'string' && r.id.trim().length > 0, 'Regra sem id válido');
        assert(!seenIds.has(r.id), `ID de regra duplicado: ${r.id}`);
        seenIds.add(r.id);
        assert(typeof r.order === 'number' && r.order >= 0, `Regra ${r.id}: order inválido`);
        assert(typeof r.priority === 'number' && r.priority >= 0, `Regra ${r.id}: priority inválido`);
        const conds = Array.isArray(r.conditions) ? r.conditions : [];
        if (conds.length === 0) fallbacks++;
        for (const c of conds) {
          assert(inputSet.has(c.field), `Regra ${r.id}: campo de condição '${c.field}' não declarado em inputFields`);
          assert(VALID_OPERATORS.has(c.operator), `Regra ${r.id}: operador inválido '${c.operator}'`);
          assert(c.value !== null && c.value !== undefined, `Regra ${r.id}: valor nulo em '${c.field}'`);
        }
        const outs = r.outputs && typeof r.outputs === 'object' ? Object.keys(r.outputs) : [];
        assert(outs.length > 0, `Regra ${r.id}: deve declarar ao menos 1 campo em outputs`);
        for (const outField of outs) {
          assert(outputSet.has(outField), `Regra ${r.id}: campo de saída '${outField}' não declarado em outputFields`);
        }
      }
      assert(fallbacks <= 1, `Permitido no máximo 1 fallback sem condições (encontrados: ${fallbacks})`);
    }
  }
} else if (engineType === 'APACHE_KIE_DMN') {
  const dmnPath = join(ROOT, 'rules', `${engineKey}.dmn`);
  assert(existsSync(dmnPath), `Arquivo DMN ausente: rules/${engineKey}.dmn`);
}

// 3. Cenários de regressão
const scenariosPath = join(ROOT, 'scenarios', 'regressao.json');
assert(existsSync(scenariosPath), 'Arquivo obrigatório ausente: scenarios/regressao.json');
if (existsSync(scenariosPath)) {
  try {
    const scenarios = JSON.parse(readFileSync(scenariosPath, 'utf-8'));
    assert(Array.isArray(scenarios) && scenarios.length > 0, 'scenarios/regressao.json deve ser um array não vazio');
    for (const sc of scenarios || []) {
      assert(typeof sc.name === 'string' && sc.name.trim().length > 0, 'Cenário sem name');
      assert(sc.input && typeof sc.input === 'object', `Cenário ${sc.name}: input obrigatório`);
      assert(sc.expectedOutput && typeof sc.expectedOutput === 'object', `Cenário ${sc.name}: expectedOutput obrigatório`);
    }
  } catch (err) {
    assert(false, `JSON inválido em scenarios/regressao.json: ${err.message}`);
  }
}

// 4. Validação dos values de ambiente (consumidos pelo Helm Chart central da plataforma)
for (const env of ['dev', 'hml', 'prod']) {
  const vf = join(ROOT, 'deploy', `values-${env}.yaml`);
  assert(existsSync(vf), `Arquivo de ambiente ausente: deploy/values-${env}.yaml`);
  if (!existsSync(vf)) continue;

  const content = readFileSync(vf, 'utf-8');
  const vKey = readYamlScalar(content, 'engineKey');
  const vType = readYamlScalar(content, 'engineType');
  const repo = readYamlNestedScalar(content, 'image', 'repository');
  const tag = readYamlNestedScalar(content, 'image', 'tag');
  const cpUrl = readYamlScalar(content, 'controlPlaneUrl');
  const kafka = readYamlScalar(content, 'kafkaBootstrapServers');

  assert(vKey === engineKey, `deploy/values-${env}.yaml: engineKey='${vKey}', esperado '${engineKey}'`);
  assert(vType === engineType, `deploy/values-${env}.yaml: engineType='${vType}', esperado '${engineType}'`);
  assert(Boolean(repo), `deploy/values-${env}.yaml: image.repository obrigatório`);
  assert(Boolean(tag), `deploy/values-${env}.yaml: image.tag obrigatório`);
  assert(Boolean(cpUrl), `deploy/values-${env}.yaml: controlPlaneUrl obrigatório`);
  assert(Boolean(kafka), `deploy/values-${env}.yaml: kafkaBootstrapServers obrigatório`);

  // Guardrail de segurança: nenhum segredo literal nos arquivos YAML
  for (const pat of FORBIDDEN_SECRET_PATTERNS) {
    assert(!pat.test(content), `deploy/values-${env}.yaml contém possível segredo literal (${pat})`);
  }

  // Guardrails estritos de produção (RN-018)
  if (env === 'prod') {
    assert(tag && tag.toLowerCase() !== 'latest', 'deploy/values-prod.yaml: proibido usar image.tag "latest" em produção (use tag imutável)');
    assert(readYamlScalar(content, 'readinessRequireSnapshot') === 'true', 'deploy/values-prod.yaml: readinessRequireSnapshot deve ser true');
    assert(readYamlNestedScalar(content, 'topologySpread', 'whenUnsatisfiable') === 'DoNotSchedule', 'deploy/values-prod.yaml: topologySpread.whenUnsatisfiable deve ser DoNotSchedule');
    assert(readYamlNestedScalar(content, 'hpa', 'enabled') === 'true', 'deploy/values-prod.yaml: hpa.enabled deve ser true');
    assert(readYamlNestedScalar(content, 'pdb', 'enabled') === 'true', 'deploy/values-prod.yaml: pdb.enabled deve ser true');
  }
}

finish();

function finish() {
  if (errors.length > 0) {
    console.error('❌ Falhas na validação do motor:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`✅ Motor '${engineKey}' (${engineType}, tenant='${tenantId}') validado com sucesso.`);
  console.log(`   inputFields:  ${inputFields.join(', ')}`);
  console.log(`   outputFields: ${outputFields.join(', ')}`);
  console.log('   values (dev/hml/prod) e guardrails de produção/segurança OK.');
}
