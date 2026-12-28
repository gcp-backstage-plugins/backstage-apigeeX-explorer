import { Alert, Button, Flex } from '@backstage/ui';
import { ApigeeApiError } from '../api';

/** The organisations an error of the API lists, when it asks for one. */
export function organizationsOf(error: unknown): string[] | undefined {
  const list =
    error instanceof ApigeeApiError ? error.details?.organizations : undefined;
  return Array.isArray(list) && list.every(name => typeof name === 'string')
    ? list
    : undefined;
}

export function OrganizationChoice(props: {
  organizations: string[];
  current?: string;
  onChoose: (organization: string) => void;
}) {
  return (
    <Alert
      status="info"
      title="Several Apigee organisations are configured: choose one."
      customActions={
        <Flex gap="2" style={{ flexWrap: 'wrap' }}>
          {props.organizations.map(name => (
            <Button
              key={name}
              size="small"
              variant={name === props.current ? 'primary' : 'secondary'}
              onPress={() => props.onChoose(name)}
            >
              {name}
            </Button>
          ))}
        </Flex>
      }
    />
  );
}
