export interface Contact {
  department: string;
  division: string;
  name: string;
  designation: string;
  contactNo: string;
  emailId: string;
  address: string;
}

export interface ContactRequest {
  department: string;
  division: string;
  name: string;
  designation: string;
  contactNo: string;
  emailId: string;
  address: string;
}


export interface ContactResponse {
  id:string;
  department: string;
  division: string;
  name: string;
  designation: string;
  contactNo: string;
  emailId: string;
  address: string;
}
