// Writes declare the keys they change with useMutation({ invalidates }) (OTTER-974), so the
// refresh lives next to the write and cannot be forgotten in one caller of it.
const noDirectInvalidation = {
    meta: {
        type: 'problem',
        docs: {
            description:
                'Refresh queries through useMutation({ invalidates }), not by calling invalidateQueries or invalidateAfterReads',
            recommended: false,
        },
        schema: [],
        messages: {
            directInvalidation:
                'Declare the keys a write changes with useMutation({ invalidates }) instead of calling invalidateQueries or invalidateAfterReads.',
        },
    },
    create(context) {
        return {
            CallExpression(node) {
                const { callee } = node
                const isMember = callee.type === 'MemberExpression' && !callee.computed
                const name = isMember ? callee.property.name : callee.type === 'Identifier' && callee.name
                // A bare invalidateQueries() is not TanStack's; the helper is refused however it is reached.
                if (name === 'invalidateAfterReads' || (isMember && name === 'invalidateQueries')) {
                    context.report({ node, messageId: 'directInvalidation' })
                }
            },
            // Catches a renamed import, which the call check above cannot see.
            ImportSpecifier(node) {
                const imported = node.imported.name ?? node.imported.value
                if (imported === 'invalidateAfterReads') context.report({ node, messageId: 'directInvalidation' })
            },
        }
    },
}

export default noDirectInvalidation
