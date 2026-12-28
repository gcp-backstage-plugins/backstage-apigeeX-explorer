/** What each environment holds besides deployments: names only. */
import { Box, Button, Flex, Text } from '@backstage/ui';
import { useId, useState } from 'react';
import type { MatrixData } from './matrixModel';

const list = (names: string[]) => names.join(', ') || 'none';

export function Resources(props: { environments: MatrixData['environments'] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <Flex direction="column" gap="2">
      <Flex>
        <Button
          size="small"
          variant="tertiary"
          aria-expanded={open}
          aria-controls={id}
          onPress={() => setOpen(!open)}
        >
          {open ? 'Hide' : 'Show'} environment resources
        </Button>
      </Flex>
      <div id={id} style={{ overflowWrap: 'anywhere' }}>
        {open
          ? props.environments.map(({ name, resources }) => (
              <Box key={name} mb="3">
                <Text as="h3" weight="bold">
                  {name}
                </Text>
                {resources ? (
                  <>
                    <Text as="p">
                      Target servers: {list(resources.targetServers)}
                    </Text>
                    <Text as="p">
                      Flow hooks:{' '}
                      {list(
                        resources.flowHooks.map(
                          h => `${h.hookPoint}: ${h.sharedFlow ?? 'nothing'}`,
                        ),
                      )}
                    </Text>
                    <Text as="p">
                      Key value maps: {list(resources.keyValueMaps)}
                    </Text>
                  </>
                ) : (
                  <Text as="p">Not read.</Text>
                )}
              </Box>
            ))
          : null}
      </div>
    </Flex>
  );
}
