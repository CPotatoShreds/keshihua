export default {
 server:{
  host:'0.0.0.0',
  allowedHosts:['terminal.local'],
  proxy:{'/api':process.env.GUANCHAO_DEV_API_URL??'http://127.0.0.1:5300'}
 },
 build:{outDir:'dist/client'}
};
