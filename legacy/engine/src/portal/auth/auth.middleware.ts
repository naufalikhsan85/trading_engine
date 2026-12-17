import type { FastifyReply, FastifyRequest } from 'fastify';

export function requireAuth(request: FastifyRequest, reply: FastifyReply, done: () => void): void {
  const user = request.session.get('user');
  if (!user) {
    reply.redirect('/login');
    return;
  }
  done();
}
