import * as React from 'react';

import * as AppUtils from '../utils';
import {HierarchyNode} from './applications-hierarchy';

const Row = ({label, children}: {label: string; children: React.ReactNode}) => (
    <>
        <dt>{label}</dt>
        <dd>{children}</dd>
    </>
);

/** What the tooltip of a node shows. Tooltips render outside the page's React tree, so nothing here can use a context. */
export const HierarchyNodeDetails = ({node, onRendered}: {node: HierarchyNode; onRendered: () => void}) => {
    React.useLayoutEffect(onRendered, [onRendered]);
    const {resource, placeholder, children} = node;
    const {metadata, kind} = resource;
    const app = AppUtils.isApp(resource) ? resource : null;
    const appSet = app || placeholder ? null : resource;
    const sources = app ? AppUtils.getAppAllSources(app) : [];
    const source = AppUtils.getAppDefaultSource(app);
    const operation = app?.status.operationState;
    const appSetHealth = appSet ? AppUtils.getAppSetHealthStatus(appSet) : null;

    return (
        <dl className='applications-hierarchy__details'>
            <Row label={kind}>
                <strong>{metadata.name}</strong>
            </Row>
            <Row label='Namespace'>{metadata.namespace}</Row>
            {app && (
                <>
                    <Row label='Project'>{app.spec.project}</Row>
                    <Row label='Health'>
                        <AppUtils.HealthStatusIcon state={app.status.health} /> {app.status.health.status}
                        {app.status.health.message && <div>{app.status.health.message}</div>}
                    </Row>
                    <Row label='Sync'>
                        <AppUtils.ComparisonStatusIcon status={app.status.sync.status} /> {app.status.sync.status}
                    </Row>
                    {source && (
                        <>
                            <Row label='Repository'>
                                {source.repoURL}
                                {sources.length > 1 && ` (and ${sources.length - 1} more)`}
                            </Row>
                            <Row label='Revision'>{source.targetRevision || 'HEAD'}</Row>
                            {source.path && <Row label='Path'>{source.path}</Row>}
                            {source.chart && <Row label='Chart'>{source.chart}</Row>}
                        </>
                    )}
                    <Row label='Destination'>
                        {app.spec.destination.name || app.spec.destination.server}
                        {app.spec.destination.namespace && ` / ${app.spec.destination.namespace}`}
                    </Row>
                </>
            )}
            {appSet && (
                <Row label='Health'>
                    <AppUtils.HealthStatusIcon state={{status: appSetHealth, message: ''}} /> {appSetHealth}
                </Row>
            )}
            {children.length > 0 && <Row label='Children'>{children.length}</Row>}
            {metadata.creationTimestamp && <Row label='Created'>{AppUtils.formatCreationTimestamp(metadata.creationTimestamp)}</Row>}
            {operation && <Row label='Last sync'>{AppUtils.formatCreationTimestamp(operation.finishedAt || operation.startedAt)}</Row>}
            {placeholder && <Row label='Details'>Not available. You may not have access to this ApplicationSet.</Row>}
        </dl>
    );
};
