import {Application, ApplicationSet} from '../../../shared/models';
import {buildHierarchy, HierarchyNode, HierarchySettings, pathTo} from './applications-hierarchy';

const TRACKING_ID = 'argocd.argoproj.io/tracking-id';
const settings: HierarchySettings = {controllerNamespace: 'argocd', appLabelKey: 'app.kubernetes.io/instance', trackingMethod: 'annotation', installationID: ''};

interface Options {
    namespace?: string;
    /** Instance name of the managing application, e.g. `root` or `team-a_root`. */
    parent?: string;
    appSet?: string;
    annotations?: Record<string, string>;
    labels?: Record<string, string>;
}

const resource = (kind: string, name: string, {namespace = 'argocd', parent, appSet, annotations, labels}: Options) => ({
    kind,
    metadata: {
        name,
        namespace,
        labels,
        annotations: {...(parent && {[TRACKING_ID]: `${parent}:argoproj.io/${kind}:${namespace}/${name}`}), ...annotations},
        ownerReferences: appSet ? [{kind: 'ApplicationSet', name: appSet}] : undefined
    },
    spec: {},
    status: {}
});
const app = (name: string, options: Options = {}) => resource('Application', name, options) as unknown as Application;
const appSet = (name: string, options: Options = {}) => resource('ApplicationSet', name, options) as unknown as ApplicationSet;

const keys = (nodes: HierarchyNode[]) => nodes.map(node => node.key);
const descendantsOf = (node: HierarchyNode): HierarchyNode[] => node.children.flatMap(child => [child, ...descendantsOf(child)]);

test('nests applications under the application that manages them', () => {
    const {roots, nodes} = buildHierarchy([app('leaf', {parent: 'middle'}), app('middle', {parent: 'root'}), app('root'), app('standalone')], [], settings);

    expect(keys(roots)).toEqual(['Application/argocd/root', 'Application/argocd/standalone']);
    expect(keys(roots[0].children)).toEqual(['Application/argocd/middle']);
    const leaf = nodes.get('Application/argocd/leaf');
    expect(keys(pathTo(leaf))).toEqual(['Application/argocd/root', 'Application/argocd/middle', 'Application/argocd/leaf']);
    expect(keys(descendantsOf(roots[0])).sort()).toEqual(['Application/argocd/leaf', 'Application/argocd/middle']);
});

test('puts an ApplicationSet between the application that manages it and the applications it generates', () => {
    const {roots, nodes} = buildHierarchy([app('root'), app('dev', {appSet: 'storefront'})], [appSet('storefront', {parent: 'root'})], settings);

    expect(keys(roots)).toEqual(['Application/argocd/root']);
    expect(keys(pathTo(nodes.get('Application/argocd/dev')))).toEqual(['Application/argocd/root', 'ApplicationSet/argocd/storefront', 'Application/argocd/dev']);
    expect(nodes.get('ApplicationSet/argocd/storefront').placeholder).toBe(false);
});

test('keeps an application and an ApplicationSet with the same name apart', () => {
    const {roots, nodes} = buildHierarchy([app('shop'), app('dev', {appSet: 'shop'})], [appSet('shop')], settings);

    expect(keys(roots)).toEqual(['ApplicationSet/argocd/shop', 'Application/argocd/shop']);
    expect(nodes.get('Application/argocd/shop').children).toEqual([]);
    expect(keys(nodes.get('ApplicationSet/argocd/shop').children)).toEqual(['Application/argocd/dev']);
});

test('resolves a parent without a namespace in the control plane namespace, not in the one of its child', () => {
    const {nodes} = buildHierarchy([app('root'), app('root', {namespace: 'team-a'}), app('child', {namespace: 'team-a', parent: 'root'})], [], settings);

    expect(nodes.get('Application/team-a/child').parent.key).toBe('Application/argocd/root');
});

test('resolves a parent in another namespace', () => {
    const {nodes} = buildHierarchy([app('root'), app('root', {namespace: 'team-a'}), app('child', {parent: 'team-a_root'})], [], settings);

    expect(nodes.get('Application/argocd/child').parent.key).toBe('Application/team-a/root');
});

test('uses the instance label only with label tracking', () => {
    const apps = [app('root'), app('child', {labels: {'app.kubernetes.io/instance': 'root'}})];

    expect(buildHierarchy(apps, [], {...settings, trackingMethod: 'label'}).nodes.get('Application/argocd/child').parent.key).toBe('Application/argocd/root');
    expect(buildHierarchy(apps, [], settings).nodes.get('Application/argocd/child').parent).toBeUndefined();
});

test.each([
    ['name', 'root:argoproj.io/Application:argocd/original'],
    ['namespace', 'root:argoproj.io/Application:team-a/copy'],
    ['kind', 'root:argoproj.io/ApplicationSet:argocd/copy'],
    ['group', 'root:example.com/Application:argocd/copy']
])('ignores a tracking id copied from a resource with another %s', (_, trackingId) => {
    const {roots} = buildHierarchy([app('root'), app('copy', {annotations: {[TRACKING_ID]: trackingId}})], [], settings);

    expect(keys(roots)).toEqual(['Application/argocd/copy', 'Application/argocd/root']);
});

test('ignores a resource tracked by another Argo CD installation', () => {
    const child = (id: string) => app('child', {parent: 'root', annotations: {'argocd.argoproj.io/installation-id': id}});
    const parentOf = (id: string) => buildHierarchy([app('root'), child(id)], [], {...settings, installationID: 'mine'}).nodes.get('Application/argocd/child').parent;

    expect(parentOf('mine')?.key).toBe('Application/argocd/root');
    expect(parentOf('other')).toBeUndefined();
});

test('moves an application whose parent is not visible to the top level', () => {
    const {roots, nodes} = buildHierarchy([app('child', {parent: 'secret'})], [], settings);

    expect(keys(roots)).toEqual(['Application/argocd/child']);
    expect(nodes.size).toBe(1);
});

test('groups generated applications under a placeholder when their ApplicationSet is not visible', () => {
    const {roots} = buildHierarchy([app('dev', {appSet: 'storefront'}), app('prod', {appSet: 'storefront'})], [], settings);

    expect(keys(roots)).toEqual(['ApplicationSet/argocd/storefront']);
    expect(roots[0].placeholder).toBe(true);
    expect(keys(roots[0].children)).toEqual(['Application/argocd/dev', 'Application/argocd/prod']);
});

test('breaks a loop so that every application stays reachable', () => {
    const apps = [app('c', {parent: 'b'}), app('b', {parent: 'a'}), app('a', {parent: 'c'}), app('below', {parent: 'c'})];
    const {roots} = buildHierarchy(apps, [], settings);

    expect(keys(roots)).toEqual(['Application/argocd/a']);
    expect(keys(descendantsOf(roots[0])).sort()).toEqual(['Application/argocd/b', 'Application/argocd/below', 'Application/argocd/c']);
});

test('treats an application that manages itself as a root', () => {
    const {roots} = buildHierarchy([app('self', {parent: 'self'}), app('child', {parent: 'self'})], [], settings);

    expect(keys(roots)).toEqual(['Application/argocd/self']);
    expect(keys(roots[0].children)).toEqual(['Application/argocd/child']);
});

test('orders roots with children first, then by name with numbers in numeric order', () => {
    const {roots} = buildHierarchy([app('app-10'), app('app-2'), app('z-root'), app('c-10', {parent: 'z-root'}), app('c-9', {parent: 'z-root'})], [], settings);

    expect(roots.map(node => node.resource.metadata.name)).toEqual(['z-root', 'app-2', 'app-10']);
    expect(roots[0].children.map(node => node.resource.metadata.name)).toEqual(['c-9', 'c-10']);
});
