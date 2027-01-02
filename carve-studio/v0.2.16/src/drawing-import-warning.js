export function confirmImportWarnings(warnings) {
  if (!warnings.length) return Promise.resolve(true);
  const dialog=document.querySelector('#drawing-import-warning');
  const details=document.querySelector('#drawing-import-warning-details');
  if (!dialog||!details) return Promise.resolve(window.confirm(warnings.join('\n\n')+'\n\nImport supported geometry?'));
  details.replaceChildren(...warnings.map(message=>{
    const item=document.createElement('li');
    item.textContent=message;
    return item;
  }));
  return new Promise(resolve=>{
    dialog.returnValue='cancel';
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='import'),{once:true});
    dialog.showModal();
  });
}
