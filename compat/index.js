// Cheerio 1.x expects the node predicates that domutils 4 moved to domhandler.
export * from 'domutils-fixed';
export { hasChildren, isCDATA, isComment, isDocument, isTag, isText } from 'domhandler';
export const findOneChild = (test, children) => children.find(test);
