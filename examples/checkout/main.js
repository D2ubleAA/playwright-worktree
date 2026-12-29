const button = document.querySelector('button');
button.disabled = false;
button.addEventListener('click', async () => {
  const { receipt } = await import('./receipt.js');
  document.querySelector('output').textContent = receipt;
});
