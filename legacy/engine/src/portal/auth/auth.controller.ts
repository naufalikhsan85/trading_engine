import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from './auth.service.js';

const authService = new AuthService();

interface LoginBody {
  username?: string;
  password?: string;
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.get('/login', async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.session.get('user')) {
      return reply.redirect('/dashboard');
    }
    return reply.view('login.ejs', { error: null });
  });

  app.post<{ Body: LoginBody }>('/login', async (request, reply) => {
    const { username, password } = request.body;
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !authService.validateCredentials(username, password)
    ) {
      return reply.view('login.ejs', { error: 'Invalid username or password' });
    }
    request.session.set('user', username);
    return reply.redirect('/dashboard');
  });

  app.post('/logout', async (request, reply) => {
    request.session.delete();
    return reply.redirect('/login');
  });

  app.get('/', async (request, reply) => {
    return reply.redirect(request.session.get('user') ? '/dashboard' : '/login');
  });
}
