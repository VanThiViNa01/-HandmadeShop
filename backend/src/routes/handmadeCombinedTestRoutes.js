// Isolated test-route wrapper; production uses handmadeCombinedRoutes.js.
const {createCombinedRouter}=require('./handmadeCombinedRoutes');
const createCombinedTestRouter=options=>createCombinedRouter({...options,testOnly:true});
module.exports={createCombinedTestRouter};
