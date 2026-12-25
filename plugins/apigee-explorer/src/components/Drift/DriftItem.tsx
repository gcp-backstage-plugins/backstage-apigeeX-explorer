/** One difference, or one resource that differs the same way in several environments. */
import { Flex, Link, Text } from '@backstage/ui';
import {
  causeOf,
  DriftBadge,
  Finding,
  isDeviation,
  KIND_LABEL,
  TYPE_LABEL,
} from './labels';

export interface Entry {
  finding: Finding;
  /** Where it is so, `the organisation` for a resource of no environment. */
  environments: string[];
  shared: boolean;
}

const value = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));

const where = (f: Finding) =>
  f.environment === null ? 'the organisation' : f.environment;

/** Its own are the proxies of a Space and their key value maps; the rest it shares. */
const isOwn = (f: Finding) =>
  f.resourceType === 'proxy' ||
  (f.resourceType === 'keyValueMap' && f.scope === 'proxy');

/** Everything that is said of a finding but its environment. */
const sameness = (f: Finding) => JSON.stringify({ ...f, environment: null });

/** The findings of its own, one entry each, then the shared ones, one per resource that differs the same way. */
export function entriesOf(findings: Finding[]): Entry[] {
  const own = findings.filter(isOwn).map(finding => ({
    finding,
    environments: [where(finding)],
    shared: false,
  }));
  const shared = new Map<string, Entry>();
  for (const finding of findings.filter(f => !isOwn(f))) {
    const key = sameness(finding);
    const entry = shared.get(key);
    if (entry) entry.environments.push(where(finding));
    else {
      shared.set(key, {
        finding,
        environments: [where(finding)],
        shared: true,
      });
    }
  }
  return [...own, ...shared.values()];
}

export function DriftItem({ entry }: { entry: Entry }) {
  const { finding } = entry;
  const environments = entry.environments.join(', ');
  return (
    <li
      aria-label={`${KIND_LABEL[finding.kind]}: ${
        TYPE_LABEL[finding.resourceType]
      } ${finding.name} in ${environments}`}
      style={{
        borderBottom: '1px solid var(--bui-border-2)',
        padding: '8px 0',
        overflowWrap: 'anywhere',
      }}
    >
      <Flex gap="2" align="center" style={{ flexWrap: 'wrap' }}>
        <DriftBadge kind={finding.kind} />
        <Text weight="bold">{finding.name}</Text>
        <Text color="secondary">
          {TYPE_LABEL[finding.resourceType]} · {environments}
        </Text>
        {finding.sourceUrl && /^https?:\/\//i.test(finding.sourceUrl) ? (
          <Link href={finding.sourceUrl} target="_blank" rel="noreferrer">
            IaC source
          </Link>
        ) : null}
      </Flex>
      {finding.attributes.map(a => (
        <div key={a.attribute}>
          <Text>
            {a.attribute}: declared {value(a.expected)}, observed{' '}
            {value(a.actual)}
            {a.hint ? ` (${a.hint})` : ''}
          </Text>
        </div>
      ))}
      {finding.reason ? (
        <div>
          <Text>
            {finding.kind === 'excluded' ? 'Excluded: ' : ''}
            {causeOf(finding.reason)}
          </Text>
        </div>
      ) : null}
      {finding.unobserved?.length ? (
        <div>
          <Text>Declared, not reported: {finding.unobserved.join(', ')}</Text>
        </div>
      ) : null}
      {finding.hint ? (
        <div>
          <Text>{finding.hint}</Text>
        </div>
      ) : null}
      {finding.notCompared?.length ? (
        <div>
          <Text color="secondary">Operation groups are not compared.</Text>
        </div>
      ) : null}
      {isDeviation(finding.kind) && finding.notDeclared.length ? (
        <div>
          <Text color="secondary">
            Not declared, so not compared: {finding.notDeclared.join(', ')}
          </Text>
        </div>
      ) : null}
    </li>
  );
}
