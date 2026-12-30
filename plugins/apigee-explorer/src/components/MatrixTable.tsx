/** One row per proxy or shared flow, one column per environment; the first column stays in view. */
import {
  Cell as TableCell,
  Column,
  Flex,
  Row as TableRow,
  TableBody,
  TableHeader,
  TableRoot,
  Text,
} from '@backstage/ui';
import type { CSSProperties } from 'react';
import { ActionLinks, LinkTemplates } from './ActionLinks';
import { DriftBadge, Kind, notCheckedText } from './Drift/labels';
import { day } from './format';
import {
  Cell,
  driftMarks,
  isOutside,
  MatrixData,
  Row,
  rowKey,
} from './matrixModel';

const NAME_WIDTH = 'min(16rem, 40vw)';
const ENVIRONMENT_REM = 11;

const sticky: CSSProperties = {
  position: 'sticky',
  left: 0,
  zIndex: 1,
  background: 'var(--bui-bg-app)',
  borderRight: '1px solid var(--bui-border-2)',
};
const wrap: CSSProperties = { overflowWrap: 'anywhere', whiteSpace: 'normal' };

const Warning = () => (
  <svg
    viewBox="0 0 24 24"
    width="1em"
    height="1em"
    fill="currentColor"
    aria-hidden="true"
    style={{ flex: 'none' }}
  >
    <path d="M12 2 23 21H1L12 2Zm-1 7v6h2V9h-2Zm0 8v2h2v-2h-2Z" />
  </svg>
);

type Old = { collectedAt: string; revisions: string[] };

/** What runs in the environment, or why that is not known. */
function Deployed({ cell }: { cell: Cell }) {
  if (cell.status === 'absent') return <Text color="secondary">Absent</Text>;
  if (cell.status !== 'deployed') {
    return (
      <Text weight="bold">
        {cell.reason === 'environment-not-collected'
          ? 'Not read'
          : 'Unknown: partial inventory'}
      </Text>
    );
  }
  return (
    <>
      {cell.revisions.map(r => (
        <div key={r.revision}>
          <Text weight="bold">Revision {r.revision}</Text>{' '}
          {r.deployStartTime ? (
            <span style={{ display: 'block', whiteSpace: 'nowrap' }}>
              <Text color="secondary">{day(r.deployStartTime)}</Text>
            </span>
          ) : null}
        </div>
      ))}
    </>
  );
}

function CellText(props: {
  cell: Cell;
  outside: boolean;
  old?: Old;
  drift?: Kind;
  reason?: string;
  traffic?: string;
}) {
  const { cell, outside, old, drift, reason, traffic } = props;
  if (cell.status === 'absent' && !drift && !traffic) {
    return <Text color="secondary">Absent</Text>;
  }
  return (
    <Flex direction="column" gap="1">
      {drift ? (
        <DriftBadge
          kind={drift}
          text={drift === 'unknown' ? notCheckedText(reason) : undefined}
        />
      ) : null}
      <Deployed cell={cell} />
      {traffic ? <Text color="secondary">{traffic}</Text> : null}
      {old ? (
        <Text color="secondary">
          Old data of {day(old.collectedAt)}: revision{' '}
          {old.revisions.join(', ')}
        </Text>
      ) : null}
      {outside ? (
        // Words and an icon, in the colour of the text: the warning colour of the theme is too light to be read.
        <Flex
          gap="1"
          align="start"
          style={{
            borderLeft: '3px solid currentColor',
            paddingLeft: 4,
          }}
        >
          <Warning />
          <Text>Outside allowed environments</Text>
        </Flex>
      ) : null}
    </Flex>
  );
}

function marks(row: Row): string[] {
  return [
    ...(row.kind === 'sharedFlow' ? ['Shared flow'] : []),
    ...(row.listed ? [] : ['Not in the proxy list']),
    ...(row.revisionSkew === 'yes' ? ['Revisions differ'] : []),
    ...(row.revisionSkew === 'unknown' ? ['Revisions not comparable'] : []),
  ];
}

function RowDrift(props: {
  row: string;
  drift?: ReturnType<typeof driftMarks>;
}) {
  if (props.drift?.deviating.has(props.row)) {
    return <DriftBadge kind="changed" text="Deviation" />;
  }
  if (props.drift?.unknown.has(props.row)) {
    return <DriftBadge kind="unknown" text="Not checked" />;
  }
  return null;
}

export function MatrixTable(props: {
  label: string;
  environments: MatrixData['environments'];
  rows: Row[];
  /** The environments of the Space; absent: no restriction. */
  allowed?: string[];
  old: Map<string, Old>;
  /** From `driftMarks`; absent when drift is not configured. */
  drift?: ReturnType<typeof driftMarks>;
  organization?: string;
  links: LinkTemplates;
  /** What the traffic says, by row and environment. */
  traffic?: Map<string, string>;
}) {
  const {
    environments,
    rows,
    allowed,
    old,
    drift,
    organization,
    links,
    traffic,
  } = props;
  return (
    // Reachable and scrollable by keyboard when the columns do not fit.
    <div
      role="region"
      aria-label={`${props.label}, scrollable`}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      style={{ overflowX: 'auto', maxWidth: '100%' }}
    >
      <TableRoot
        aria-label={props.label}
        style={{
          minWidth: `calc(${NAME_WIDTH} + ${
            environments.length * ENVIRONMENT_REM
          }rem)`,
        }}
      >
        <TableHeader>
          <Column
            id="name"
            isRowHeader
            style={{ ...sticky, zIndex: 2, width: NAME_WIDTH }}
          >
            Name
          </Column>
          {environments.map(environment => (
            <Column
              key={environment.name}
              id={`env-${environment.name}`}
              style={{ width: `${ENVIRONMENT_REM}rem` }}
            >
              {environment.name}
              {environment.collected ? '' : ' (not read)'}
            </Column>
          ))}
        </TableHeader>
        <TableBody>
          {rows.map(row => (
            <TableRow key={rowKey(row)} id={rowKey(row)}>
              <TableCell style={sticky}>
                <div style={wrap}>
                  <Text weight="bold">{row.name}</Text>
                  <RowDrift row={rowKey(row)} drift={drift} />
                  {row.kind === 'proxy' ? (
                    <ActionLinks
                      templates={links.proxy}
                      values={{ organization, proxy: row.name }}
                      about={row.name}
                    />
                  ) : null}
                  {marks(row).map(mark => (
                    <div key={mark}>
                      <Text color="secondary">{mark}</Text>
                    </div>
                  ))}
                </div>
              </TableCell>
              {row.cells.map(cell => (
                <TableCell key={cell.environment}>
                  <div style={wrap}>
                    <CellText
                      cell={cell}
                      outside={isOutside(allowed, row, cell)}
                      drift={drift?.cells.get(
                        `${rowKey(row)}\n${cell.environment}`,
                      )}
                      reason={drift?.reasons.get(
                        `${rowKey(row)}\n${cell.environment}`,
                      )}
                      old={old.get(`${rowKey(row)}\n${cell.environment}`)}
                      traffic={traffic?.get(
                        `${rowKey(row)}\n${cell.environment}`,
                      )}
                    />
                    {row.kind === 'proxy' && cell.status === 'deployed'
                      ? cell.revisions.map(r => (
                          <ActionLinks
                            key={r.revision}
                            templates={links.deployment}
                            values={{
                              organization,
                              proxy: row.name,
                              environment: cell.environment,
                              revision: r.revision,
                            }}
                            about={`${row.name} in ${cell.environment}${
                              cell.revisions.length > 1
                                ? `, revision ${r.revision}`
                                : ''
                            }`}
                          />
                        ))
                      : null}
                  </div>
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </TableRoot>
    </div>
  );
}
