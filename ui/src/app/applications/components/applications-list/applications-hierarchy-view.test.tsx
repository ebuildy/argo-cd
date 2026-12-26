import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import '@testing-library/jest-dom';
import {NavigationManager} from 'argo-ui';
import {createMemoryHistory} from 'history';
import * as React from 'react';
import {Route, Router} from 'react-router';
import {NEVER, Subject} from 'rxjs';

import {AuthSettingsCtx, Context} from '../../../shared/context';
import {Application, ApplicationSet} from '../../../shared/models';
import {services} from '../../../shared/services';
import {ApplicationSetsList} from './application-sets-list';
import {ApplicationsList} from './applications-list';

// Renders the real page and graph. Only the API services, the sidebar around the page and the closed
// panels are stubbed.

jest.mock('../../../sidebar/sidebar', () => {
    const target = {current: document.createElement('div')};
    return {useSidebarTarget: () => target};
});

jest.mock('../application-sync-panel/application-sync-panel', () => ({ApplicationSyncPanel: () => null}));
jest.mock('../applications-sync-panel/applications-sync-panel', () => ({ApplicationsSyncPanel: () => null}));
jest.mock('../applications-refresh-panel/applications-refresh-panel', () => ({ApplicationsRefreshPanel: () => null}));
jest.mock('../application-create-panel/application-create-panel', () => ({ApplicationCreatePanel: () => null}));

const metadata = (kind: string, name: string, parent?: string) => ({
    name,
    namespace: 'argocd',
    creationTimestamp: '2026-01-01T00:00:00Z',
    annotations: parent ? {'argocd.argoproj.io/tracking-id': `${parent}:argoproj.io/${kind}:argocd/${name}`} : {}
});

const app = (name: string, {parent, appSet, health = 'Healthy', project = 'default'}: {parent?: string; appSet?: string; health?: string; project?: string} = {}) =>
    ({
        kind: 'Application',
        metadata: {...metadata('Application', name, parent), ownerReferences: appSet ? [{kind: 'ApplicationSet', name: appSet}] : undefined},
        spec: {project, source: {repoURL: 'https://example.com/repo', path: name}, destination: {name: 'in-cluster', namespace: 'default'}},
        status: {sync: {status: 'Synced'}, health: {status: health}, summary: {}}
    }) as unknown as Application;

const appSet = (name: string, parent?: string) =>
    ({kind: 'ApplicationSet', metadata: metadata('ApplicationSet', name, parent), spec: {}, status: {resourcesCount: 2, health: {status: 'Healthy'}}}) as unknown as ApplicationSet;

const APPS = [app('root'), app('standalone'), app('billing', {parent: 'root'}), app('dev', {appSet: 'storefront'}), app('prod', {appSet: 'storefront', health: 'Degraded'})];
const APP_SETS = [appSet('storefront', 'root')];

let appEvents: Subject<any>;

function stubApi(apps = APPS, appSets: ApplicationSet[] | Error = APP_SETS) {
    jest.spyOn(services.applications, 'list').mockImplementation((_, kind) =>
        kind === 'application'
            ? Promise.resolve({items: apps, metadata: {resourceVersion: '1'}} as any)
            : appSets instanceof Error
              ? Promise.reject(appSets)
              : Promise.resolve({items: appSets, metadata: {resourceVersion: '1'}} as any)
    );
}

function renderAt(url: string) {
    const history = createMemoryHistory({initialEntries: [url]});
    const apis = {navigation: new NavigationManager(history), notifications: {show: jest.fn()}, popup: {confirm: jest.fn()}, baseHref: '/', history};
    const settings = {controllerNamespace: 'argocd', trackingMethod: 'annotation', appLabelKey: 'app.kubernetes.io/instance', installationID: ''};
    render(
        <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
            <AuthSettingsCtx.Provider value={settings as any}>
                <Context.Provider value={apis as any}>
                    <Router history={history}>
                        <Route path='/applications' exact={true} component={ApplicationsList} />
                        <Route path='/applicationsets' exact={true} component={ApplicationSetsList} />
                    </Router>
                </Context.Provider>
            </AuthSettingsCtx.Provider>
        </QueryClientProvider>
    );
    return history;
}

const node = (name: string) => screen.findByRole('link', {name});
const nodeNames = () => [...document.querySelectorAll('.application-resource-tree__node-title')].map(title => title.textContent);
const box = (name: string) =>
    screen.getByText(name, {selector: '.application-resource-tree__node-title, .application-resource-tree__node-title *'}).closest<HTMLElement>('.application-resource-tree__node');
const left = (name: string) => parseInt(box(name).style.left, 10);

services.viewPreferences.init();
const defaultAppList = JSON.stringify(services.viewPreferences.getCurrentPreferences().appList);

beforeEach(() => {
    // The page saves its filters, which would otherwise carry over to the next test.
    services.viewPreferences.updatePreferences({appList: JSON.parse(defaultAppList)});
    appEvents = new Subject();
    stubApi();
    jest.spyOn(services.applications, 'watch').mockImplementation(kind => (kind === 'application' ? appEvents : NEVER) as any);
    jest.spyOn(services.clusters, 'list').mockResolvedValue([]);
    jest.spyOn(services.users, 'get').mockResolvedValue({loggedIn: true} as any);
    jest.spyOn(services.projects, 'list').mockResolvedValue([]);
});

afterEach(() => jest.restoreAllMocks());

test('draws every application at once, each to the right of what manages it', async () => {
    renderAt('/applications?view=hierarchy');

    await node('root');
    expect(nodeNames().sort()).toEqual(['billing', 'dev', 'prod', 'root', 'standalone', 'storefront']);
    expect(left('standalone')).toBe(left('root'));
    expect(left('billing')).toBeGreaterThan(left('root'));
    expect(left('storefront')).toBe(left('billing'));
    expect(left('dev')).toBeGreaterThan(left('storefront'));
    // One connection for each of billing, storefront, dev and prod.
    expect(document.querySelectorAll('.application-resource-tree__edge')).toHaveLength(4);
});

test.each([
    ['root', '/applications/argocd/root'],
    ['billing', '/applications/argocd/billing'],
    ['storefront', '/applicationsets/argocd/storefront']
])('opens the details page of %s, whether or not it has children', async (name, path) => {
    const history = renderAt('/applications?view=hierarchy');

    fireEvent.click(await node(name));

    expect(history.location.pathname).toBe(path);
    expect(history.length).toBe(2);
});

test('opens the details page from anywhere on the node', async () => {
    const history = renderAt('/applications?view=hierarchy');
    await node('billing');

    fireEvent.click(box('billing'));

    expect(history.location.pathname).toBe('/applications/argocd/billing');
});

test('leaves a modified click on the link to the browser', async () => {
    const history = renderAt('/applications?view=hierarchy');

    fireEvent.click(await node('billing'), {metaKey: true});

    expect(history.location.pathname).toBe('/applications');
});

test('collapses and expands a node without opening it', async () => {
    const history = renderAt('/applications?view=hierarchy');
    await node('root');

    fireEvent.click(screen.getByRole('button', {name: 'Collapse storefront'}));
    expect(nodeNames().sort()).toEqual(['billing', 'root', 'standalone', 'storefront']);

    fireEvent.click(screen.getByRole('button', {name: 'Expand storefront'}));
    expect(nodeNames()).toHaveLength(6);
    expect(history.location.pathname).toBe('/applications');
});

test('collapses and expands everything from the toolbar', async () => {
    renderAt('/applications?view=hierarchy');
    await node('root');

    fireEvent.click(screen.getByTitle('Collapse all'));
    expect(nodeNames()).toEqual(['root', 'standalone']);

    fireEvent.click(screen.getByTitle('Expand all'));
    expect(nodeNames()).toHaveLength(6);
});

describe('tooltip', () => {
    const tooltip = () => document.querySelector('.applications-hierarchy__details');

    test('shows the details of the hovered application, one at a time', async () => {
        renderAt('/applications?view=hierarchy');
        await node('billing');
        expect(tooltip()).toBeNull();

        fireEvent.mouseEnter(box('billing'));
        await waitFor(() => expect(tooltip()).toHaveTextContent('Applicationbilling'));
        ['Projectdefault', 'Health Healthy', 'Sync Synced', 'https://example.com/repo', 'in-cluster / default'].forEach(text => expect(tooltip()).toHaveTextContent(text));

        fireEvent.mouseLeave(box('billing'));
        await waitFor(() => expect(tooltip()).toBeNull());

        fireEvent.mouseEnter(box('prod'));
        await waitFor(() => expect(tooltip()).toHaveTextContent('Degraded'));
        expect(document.querySelectorAll('.applications-hierarchy__details')).toHaveLength(1);
    });

    test('shows the details of an ApplicationSet', async () => {
        renderAt('/applications?view=hierarchy');
        await node('storefront');

        fireEvent.mouseEnter(box('storefront'));

        await waitFor(() => expect(tooltip()).toHaveTextContent('ApplicationSetstorefront'));
        expect(tooltip()).toHaveTextContent('Children2');
        expect(tooltip()).not.toHaveTextContent('Project');
    });

    test('says when the details of an ApplicationSet are not available', async () => {
        stubApi(APPS, []);
        renderAt('/applications?view=hierarchy');
        await node('dev');

        fireEvent.mouseEnter(box('storefront'));

        await waitFor(() => expect(tooltip()).toHaveTextContent('You may not have access to this ApplicationSet'));
        expect(tooltip()).not.toHaveTextContent('Health');
    });

    test('shows when the link of a node gets the keyboard focus', async () => {
        renderAt('/applications?view=hierarchy');

        fireEvent.focus(await node('billing'));

        await waitFor(() => expect(tooltip()).toHaveTextContent('billing'));
    });

    test('does not show when the pointer only crosses a node', async () => {
        renderAt('/applications?view=hierarchy');
        await node('billing');

        fireEvent.mouseEnter(box('billing'));
        fireEvent.mouseLeave(box('billing'));
        await act(() => new Promise(resolve => setTimeout(resolve, 400)));

        expect(tooltip()).toBeNull();
    });
});

test('zooms the graph', async () => {
    renderAt('/applications?view=hierarchy');
    await node('root');

    fireEvent.click(screen.getByTitle('Zoom out'));

    expect(screen.getByText('90%')).toBeInTheDocument();
    expect(document.querySelector<HTMLElement>('.application-resource-tree').style.transform).toBe('scale(0.9)');
});

test('a filter keeps the matching applications and dims what only leads to them', async () => {
    renderAt('/applications?view=hierarchy&health=Degraded');

    await node('prod');
    expect(nodeNames().sort()).toEqual(['prod', 'root', 'storefront']);
    expect(box('prod')).not.toHaveClass('applications-hierarchy__node--context');
    expect(box('root')).toHaveClass('applications-hierarchy__node--context');
    expect(box('storefront')).toHaveClass('applications-hierarchy__node--context');
});

test('a filter shows matches below a collapsed node', async () => {
    const history = renderAt('/applications?view=hierarchy');
    await node('root');
    fireEvent.click(screen.getByTitle('Collapse all'));

    act(() => history.push('/applications?view=hierarchy&search=prod'));

    expect(await node('prod')).toBeInTheDocument();
});

test('says when nothing matches', async () => {
    renderAt('/applications?view=hierarchy&search=nothing-like-this');

    expect(await screen.findByText('No matching applications found')).toBeInTheDocument();
});

test('a project filter still shows the ancestors in other projects', async () => {
    stubApi([app('root'), app('billing', {parent: 'root', project: 'payments'}), app('other')], []);
    renderAt('/applications?view=hierarchy&proj=payments');

    await node('billing');
    expect(nodeNames()).toEqual(['root', 'billing']);
    expect(jest.mocked(services.applications.list).mock.calls.find(([, kind]) => kind === 'application')[0]).toEqual([]);
});

test.each([
    ['are not visible to the user', [] as ApplicationSet[]],
    ['fail to load', new Error('boom')]
])('groups generated applications under a node that opens nothing when ApplicationSets %s', async (_, appSets) => {
    stubApi(APPS, appSets);
    const history = renderAt('/applications?view=hierarchy');

    await node('dev');
    expect(screen.queryByRole('link', {name: 'storefront'})).not.toBeInTheDocument();
    expect(left('dev')).toBeGreaterThan(left('storefront'));
    fireEvent.click(box('storefront'));
    expect(history.location.pathname).toBe('/applications');
});

test('shows a child application as soon as the watch reports it', async () => {
    renderAt('/applications?view=hierarchy');
    await node('root');

    await waitFor(() => expect(appEvents.observed).toBe(true));
    act(() => appEvents.next({type: 'ADDED', application: app('added', {parent: 'root'})}));

    expect(await node('added')).toBeInTheDocument();
    expect(left('added')).toBe(left('billing'));
});

test('is offered by the view switcher', async () => {
    renderAt('/applications?view=tiles');
    const hierarchy = await screen.findByTitle('Hierarchy');
    expect([...hierarchy.parentElement.children].map(icon => icon.getAttribute('title'))).toEqual(['Tiles', 'List', 'Hierarchy', 'Summary']);
    fireEvent.click(hierarchy);

    expect(await screen.findByTitle('Collapse all')).toBeInTheDocument();
    expect(screen.getByTitle('Hierarchy')).toHaveClass('selected');
});

test('the ApplicationSets page shows tiles, offers no hierarchy, and keeps the saved view', async () => {
    services.viewPreferences.updatePreferences({appList: {...services.viewPreferences.getCurrentPreferences().appList, view: 'hierarchy'}});
    renderAt('/applicationsets');

    await screen.findByRole('link', {name: 'storefront'});
    expect(screen.queryByTitle('Hierarchy')).not.toBeInTheDocument();
    expect(screen.getByTitle('Tiles')).toHaveClass('selected');
    expect(services.viewPreferences.getCurrentPreferences().appList.view).toBe('hierarchy');
});
