import axios from 'axios';
import { genChartData } from './utils';

jest.mock('axios', () => ({ post: jest.fn() }));

it('sends the login with a chart query', async () => {
    axios.post.mockResolvedValue({ data: { records: [] } });

    await genChartData('SELECT Id FROM Order__c', 'revenue', { getAccessToken: () => 'my-token' });

    expect(axios.post).toHaveBeenCalledWith(
        '/query',
        { query: 'SELECT Id FROM Order__c' },
        { headers: { Authorization: 'Bearer my-token' } }
    );
});
