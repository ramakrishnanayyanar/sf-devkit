// 🧪 Test class skeleton: an @isTest class for an Apex class, one test per public method, ready for asserts.
// shortcut: a regex reading of signatures, not a parser (inner classes and generics with commas are read loosely); upgrade if it misses real cases.

const SKIP = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'else']);

/** Sample value for a parameter type. Pure. */
export function sample(type) {
  const t = type.trim();
  if (/^String$/i.test(t)) return "'test'";
  if (/^(Integer|Long)$/i.test(t)) return '1';
  if (/^(Decimal|Double)$/i.test(t)) return '1.0';
  if (/^Boolean$/i.test(t)) return 'true';
  if (/^Date$/i.test(t)) return 'Date.today()';
  if (/^Datetime$/i.test(t)) return 'Datetime.now()';
  if (/^(List|Set)\s*</i.test(t) || /\[\]$/.test(t)) return `new ${t.replace(/\[\]$/, '[]{}')}${/\[\]$/.test(t) ? '' : '()'}`.replace('[]{}()', '[]{}');
  if (/^Map\s*</i.test(t)) return `new ${t}()`;
  if (/__(c|mdt)$/i.test(t) || /^(Account|Contact|Lead|Opportunity|Case|User|Task|Event)$/.test(t)) return `new ${t}()`;
  return 'null';
}

const params = (p) => (p.trim() ? p.split(',').map((x) => x.trim().split(/\s+/).slice(0, -1).join(' ')).filter(Boolean) : []);

/** Public / global methods and the constructor of an Apex class. Pure. */
export function apexSignatures(source) {
  const src = String(source || '').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:\\.|[^'\\])*'/g, "''");
  const cls = /\bclass\s+(\w+)/i.exec(src)?.[1] || 'MyClass';
  const isTest = /@isTest/i.test(src);
  const methods = []; let ctor = null;
  const re = /\b(public|global)\s+((?:(?:static|override|virtual|abstract|webservice)\s+)*)([\w<>,.[\]\s]+?)\s+(\w+)\s*\(([^)]*)\)\s*(?:\{|throws)/gi;
  for (const m of src.matchAll(re)) {
    if (SKIP.has(m[4].toLowerCase()) || /\babstract\b/i.test(m[2])) continue;
    methods.push({ name: m[4], static: /\bstatic\b/i.test(m[2]), returns: m[3].trim(), params: params(m[5]) });
  }
  const c = new RegExp(String.raw`\b(?:public|global)\s+${cls}\s*\(([^)]*)\)`, 'i').exec(src);
  if (c) ctor = { params: params(c[1]) };
  return { cls, isTest, methods, ctor };
}

/** The test class text. Pure. */
export function testSkeleton(source, name) {
  const { cls, methods, ctor } = apexSignatures(source);
  const tn = name || `${cls}Test`;
  const make = `${cls} obj = new ${cls}(${(ctor?.params || []).map(sample).join(', ')});`;
  const seen = {};
  const tests = methods.map((m) => {
    const n = (seen[m.name] = (seen[m.name] || 0) + 1) > 1 ? `${m.name}${seen[m.name]}` : m.name;
    const call = `${m.static ? cls : 'obj'}.${m.name}(${m.params.map(sample).join(', ')})`;
    const isVoid = /^void$/i.test(m.returns);
    return `    @isTest
    static void ${n}_works() {
${m.static ? '' : `        ${make}\n`}        Test.startTest();
        ${isVoid ? `${call};` : `${m.returns} result = ${call};`}
        Test.stopTest();
        ${isVoid ? '// TODO: query what the method changed and check it, e.g. Assert.areEqual(expected, actual);' : `Assert.isNotNull(result, '${m.name} should return a value');\n        // TODO: check the value itself, e.g. Assert.areEqual(expected, result);`}
    }`;
  });
  return `@isTest
private class ${tn} {
    @TestSetup
    static void makeData() {
        // Create the records the tests need, for example:
        // insert new Account(Name = 'Test Account');
    }

${tests.join('\n\n') || `    @isTest
    static void works() {
        // ${cls} has no public methods to call.
    }`}
}
`;
}
