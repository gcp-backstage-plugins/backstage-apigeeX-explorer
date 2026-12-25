/**
 * The IAM page, the custom role and the Terraform example against the allow-list of the client (LOT-027, #162): a
 * method added without its row and its permission fails here.
 */
import fs from 'fs';
import path from 'path';
import { allowListedMethods } from './requests';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const REFERENCE =
  'https://docs.cloud.google.com/apigee/docs/reference/apis/apigee/rest/v1/';
/** Asked for only with `apigeeExplorer.drift.compareApiProducts`. */
const PRODUCTS = 'apigee.apiproducts.list';

const methods = allowListedMethods();
const permissions = [...new Set(methods.map(m => m.permission))].sort();
const always = permissions.filter(p => p !== PRODUCTS);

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
      expect(permission).toMatch(/\.(list|get|getSharedFlow)$/);
      expect(permission).not.toContain('keyvaluemapentries');
    }
    expect(page).toContain('apigee.keyvaluemapentries.get');
    expect(page).toContain('No `keyvaluemapentries` permission is needed');
  });
});

describe('the custom role', () => {
  it('holds exactly the permissions of the methods, the products apart', () => {
    const yaml = read('templates/iam/apigee-explorer-role.yaml');
    const listed = [...yaml.matchAll(/^- (apigee\.[\w.]+)$/gm)].map(m => m[1]);
    expect(listed.sort()).toEqual(always);
    expect(yaml).toMatch(new RegExp(`^# - ${PRODUCTS}$`, 'm'));
  });
});

describe('the Terraform example', () => {
  const main = read('templates/terraform/main.tf');
  const list = (name: string) =>
    quoted(new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(main)![1]);

  it('grants exactly the permissions of the methods', () => {
    expect(list('read_permissions')).toEqual(always);
    expect(list('api_product_permissions')).toEqual([PRODUCTS]);
    expect(quoted(main)).toEqual(permissions);
  });

  it('leaves the API products off by default', () => {
    expect(read('templates/terraform/variables.tf')).toMatch(
      /variable "compare_api_products" \{[^}]*default\s+= false/,
    );
  });

  it('creates no key', () => {
    const all = ['main.tf', 'variables.tf', 'outputs.tf']
      .map(f => read(`templates/terraform/${f}`))
      .join('\n');
    expect(all).not.toMatch(/google_service_account_key|private_key/);
  });
});
