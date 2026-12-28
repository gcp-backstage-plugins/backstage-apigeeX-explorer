/**
 * The IAM page, the custom role and the Terraform example against the allow-list of the client (LOT-027, #162): a
 * method added without its row and its permission fails here.
 */
import fs from 'fs';
import path from 'path';
import { allowListedMethods } from './requests';

const ROOT = path.resolve(__dirname, '../../../..');
// test: reads files of this repository, names written in the test
// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const REFERENCE =
  'https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/';
/** Asked for only with `apigeeExplorer.drift.compareApiProducts`. */
const PRODUCTS = 'apigee.apiproducts.list';
/** Asked for only when the traffic of the proxies is read, which nothing does yet. */
const USAGE = 'apigee.environments.getStats';

const methods = allowListedMethods();
const permissions = [...new Set(methods.map(m => m.permission))].sort();
const always = permissions.filter(p => p !== PRODUCTS && p !== USAGE);

const quoted = (text: string) =>
  [...text.matchAll(/"(apigee\.[\w.]+)"/g)].map(m => m[1]).sort();

describe('the IAM page', () => {
  const page = read('docs/iam-permissions.md');
  const rows = [
    ...page.matchAll(
      /^\| `(organizations\.[\w.]+)` \| `(apigee\.[\w.]+)` \| \[[^\]]+\]\(([^)]+)\) \|/gm,
    ),
  ].map(([, method, permission, url]) => ({ method, permission, url }));

  it('has one row per method the client can call, with its page', () => {
    expect([...rows].sort((a, b) => a.method.localeCompare(b.method))).toEqual(
      [...methods]
        .sort((a, b) => a.method.localeCompare(b.method))
        .map(({ method, permission }) => {
          const parts = method.split('.');
          const verb = parts.pop();
          return {
            method,
            permission,
            url: `${REFERENCE}${parts.join('.')}/${verb}`,
          };
        }),
    );
  });

  it('asks for no write and no key value map entry', () => {
    for (const permission of permissions) {
      expect(permission).toMatch(/\.(list|get|getSharedFlow|getStats)$/);
      expect(permission).not.toContain('keyvaluemapentries');
    }
    expect(page).toContain('apigee.keyvaluemapentries.get');
    expect(page).toContain('No `keyvaluemapentries` permission is needed');
  });
});

describe('the custom role', () => {
  it('holds exactly the permissions of the methods, the optional ones apart', () => {
    const yaml = read('templates/iam/apigee-explorer-role.yaml');
    const listed = [...yaml.matchAll(/^- (apigee\.[\w.]+)$/gm)].map(m => m[1]);
    expect(listed.sort()).toEqual(always);
    expect(yaml).toMatch(new RegExp(`^# - ${PRODUCTS}$`, 'm'));
    expect(yaml).toMatch(new RegExp(`^# - ${USAGE}$`, 'm'));
  });
});

/** What must never be granted: a wildcard, or a permission of another service than Apigee. */
function refusedGrants(text: string): string[] {
  return [...text.matchAll(/(?:^- |")([a-z]+\.[\w*]+(?:\.[\w*]+)+)"?/gm)]
    .map(m => m[1])
    .filter(p => !/^apigee\.\w+\.\w+$/.test(p));
}

/** Resources that replace what others granted, or that no read-only example needs. */
function refusedResources(terraform: string): string[] {
  const allowed = [
    'google_project_iam_custom_role',
    'google_project_iam_member',
    'google_service_account_iam_member',
  ];
  return [...terraform.matchAll(/^resource "(\w+)"/gm)]
    .map(m => m[1])
    .filter(type => !allowed.includes(type));
}

/** Whether an optional list of permissions joins the role only behind its variable. */
const behindSwitch = (terraform: string, list: string, variable: string) =>
  terraform.split(`local.${list}`).length === 2 &&
  terraform.includes(`var.${variable} ? local.${list} : []`);
const productsBehindSwitch = (terraform: string) =>
  behindSwitch(terraform, 'api_product_permissions', 'compare_api_products');

describe('what the templates must never do', () => {
  it.each([
    ['a wildcard', '- apigee.proxies.*'],
    ['a wildcard in a list', '    "apigee.*.list",'],
    ['another service', '- storage.objects.get'],
    ['another service in a list', '    "iam.serviceAccounts.actAs",'],
  ])('is caught: %s', (_case, line) => {
    expect(refusedGrants(line)).toHaveLength(1);
  });

  it('is caught: an authoritative binding, products always on', () => {
    expect(
      refusedResources('resource "google_project_iam_binding" "x" {'),
    ).toEqual(['google_project_iam_binding']);
    expect(
      productsBehindSwitch(
        'concat(local.read_permissions, local.api_product_permissions)',
      ),
    ).toBe(false);
  });

  it('is in neither template', () => {
    const main = read('templates/terraform/main.tf');
    expect(refusedGrants(main)).toEqual([]);
    expect(
      refusedGrants(read('templates/iam/apigee-explorer-role.yaml')),
    ).toEqual([]);
    expect(refusedResources(main)).toEqual([]);
    expect(productsBehindSwitch(main)).toBe(true);
    expect(behindSwitch(main, 'usage_permissions', 'collect_usage')).toBe(true);
  });
});

describe('the Terraform example', () => {
  const main = read('templates/terraform/main.tf');
  const list = (name: string) =>
    // test: name is one of two literals below
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    quoted(new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(main)![1]);

  it('grants exactly the permissions of the methods', () => {
    expect(list('read_permissions')).toEqual(always);
    expect(list('api_product_permissions')).toEqual([PRODUCTS]);
    expect(list('usage_permissions')).toEqual([USAGE]);
    expect(quoted(main)).toEqual(permissions);
  });

  it('leaves the API products off by default', () => {
    expect(read('templates/terraform/variables.tf')).toMatch(
      /variable "compare_api_products" \{[^}]*default\s+= false/,
    );
  });

  it('leaves the traffic of the proxies off by default', () => {
    expect(read('templates/terraform/variables.tf')).toMatch(
      /variable "collect_usage" \{[^}]*default\s+= false/,
    );
  });

  it('creates no key', () => {
    const all = ['main.tf', 'variables.tf', 'outputs.tf']
      .map(f => read(`templates/terraform/${f}`))
      .join('\n');
    expect(all).not.toMatch(/google_service_account_key|private_key/);
  });
});
